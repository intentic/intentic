import { extname, join } from "node:path";
import type { WorkspaceBucket, WorkspaceClassification, WorkspaceTree } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { withRegularFile } from "../../store/plain-files/regular-file.js";

// Local mirror of a walked tree node: zod's recursive `get children()` degrades to `Record<string, unknown>[]` in a
// cross-package .d.ts, so we cast once at the entry point instead (walkWorkspaceTree is the source of this shape).
type TreeNode = { name: string; path: string; type: "file" | "dir"; size?: number; ignored?: boolean; children?: TreeNode[] };

// Deterministic, no-LLM workspace classifier: a 3-stage cascade (repo markers, magic bytes, extension/text fallback)
// sorting /work into coarse buckets. Runs over the already-walked WorkspaceTree, skipping `ignored` entries, so it
// never touches disk itself and only proposes, never moves anything.

type Item = WorkspaceClassification["classifications"][number];

// Stage 1: a directory holding any of these at its root is one repo unit, not descended into further.
const REPO_MARKERS = new Set([
    "package.json",
    "go.mod",
    "Cargo.toml",
    "pyproject.toml",
    "setup.py",
    "pom.xml",
    "build.gradle",
    "composer.json",
    "Gemfile",
]);
const REPO_MARKER_SUFFIXES = [".sln", ".csproj"];

const repoMarker = (children: readonly TreeNode[]): string | undefined => {
    for (const child of children) {
        if (child.type !== "file") {
            continue;
        }
        if (REPO_MARKERS.has(child.name) || REPO_MARKER_SUFFIXES.some((s) => child.name.endsWith(s))) {
            return child.name;
        }
    }
    return undefined;
};

// Stage 2: magic-byte MIME to bucket; docx/xlsx/pptx resolve to OOXML mimes, not "application/zip".
const DOC_MIMES = new Set([
    "application/pdf",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "application/vnd.oasis.opendocument.text",
    "application/vnd.oasis.opendocument.spreadsheet",
    "application/vnd.oasis.opendocument.presentation",
    "application/epub+zip",
]);
const ARCHIVE_MIMES = new Set([
    "application/zip",
    "application/x-tar",
    "application/gzip",
    "application/x-7z-compressed",
    "application/vnd.rar",
    "application/x-bzip2",
]);

const mimeBucket = (mime: string): WorkspaceBucket | undefined => {
    if (mime.startsWith("image/") || mime.startsWith("audio/") || mime.startsWith("video/")) {
        return "media";
    }
    if (DOC_MIMES.has(mime)) {
        return "documents";
    }
    if (ARCHIVE_MIMES.has(mime)) {
        return "archives";
    }
    return undefined;
};

// Stage 3: extension to bucket, for text formats magic bytes can't see (.md, .csv, .svg have no signature).
const EXT_BUCKET: Record<string, WorkspaceBucket> = {
    ".pdf": "documents",
    ".doc": "documents",
    ".docx": "documents",
    ".odt": "documents",
    ".rtf": "documents",
    ".txt": "documents",
    ".md": "documents",
    ".csv": "documents",
    ".xls": "documents",
    ".xlsx": "documents",
    ".ods": "documents",
    ".ppt": "documents",
    ".pptx": "documents",
    ".odp": "documents",
    ".epub": "documents",
    ".png": "media",
    ".jpg": "media",
    ".jpeg": "media",
    ".gif": "media",
    ".webp": "media",
    ".svg": "media",
    ".mp3": "media",
    ".wav": "media",
    ".flac": "media",
    ".mp4": "media",
    ".mov": "media",
    ".mkv": "media",
    ".zip": "archives",
    ".tar": "archives",
    ".gz": "archives",
    ".tgz": "archives",
    ".7z": "archives",
    ".rar": "archives",
    ".bz2": "archives",
};

// Last-resort text sniff for extension-less, magic-less files: UTF-8-ish with no NUL or stray control bytes reads as a
// document, otherwise it's opaque binary. The walk lists anything that is no folder as a file, a named pipe too: that is
// neither, and has nothing to read.
const isProbablyText = async (abs: string): Promise<boolean> =>
    (await withRegularFile(abs, {}, async (handle) => {
        const buf = Buffer.alloc(4096);
        const { bytesRead } = await handle.read(buf, 0, 4096, 0);
        for (const b of buf.subarray(0, bytesRead)) {
            if (b === 9 || b === 10 || b === 13) {
                continue;
            } // tab, LF, CR
            if (b < 32) {
                return false;
            } // NUL / other C0 control byte ⇒ binary
        }
        return true;
    })) ?? false;

const classifyFile = async (abs: string, path: string): Promise<Item> => {
    // Loaded by the first file that needs it: imported, it cost every start of the daemon 80 ms (2026-12-31).
    const { fileTypeFromFile } = await import("file-type");
    const magic = await fileTypeFromFile(abs);
    if (magic) {
        // A recognized binary with no bucket (e.g. application/wasm) is still "other", keeping the mime as the reason.
        return { path, bucket: mimeBucket(magic.mime) ?? "other", reason: `magic:${magic.mime}` };
    }
    const ext = extname(path).toLowerCase();
    const byExt = EXT_BUCKET[ext];
    if (byExt) {
        return { path, bucket: byExt, reason: `ext:${ext}` };
    }
    if (await isProbablyText(abs)) {
        return { path, bucket: "documents", reason: "text-content" };
    }
    return { path, bucket: "other", reason: "unknown" };
};

// Classifies a walked tree: repo dirs collapse to one entry without descending, every other loose file gets a bucket.
// `root` resolves root-relative paths back to absolute for magic/text reads.
export const classifyWorkspace = async (root: string, tree: WorkspaceTree): Promise<WorkspaceClassification> => {
    const classifications: Item[] = [];
    const visit = async (entries: readonly TreeNode[]): Promise<void> => {
        for (const entry of entries) {
            if (entry.ignored) {
                continue; // Grayed (node_modules, .git, .gitignore'd): not part of the dropped workspace.
            }
            if (entry.type === "dir") {
                const children = entry.children ?? [];
                const marker = repoMarker(children);
                if (marker) {
                    classifications.push({ path: entry.path, bucket: "repositories", reason: `repository:${marker}` });
                    continue; // one repo unit: do not descend
                }
                // Sequential I/O preserves tree traversal order.
                await visit(children);
            } else {
                // see above
                classifications.push(await classifyFile(join(root, entry.path), entry.path));
            }
        }
    };
    await visit(tree.tree as unknown as readonly TreeNode[]);
    return { classifications };
};
