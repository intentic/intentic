import type { StackFile, StackFiles } from "@intentic/sandbox-contract/schemas/device-stacks";
import type { Header } from "tar-stream";
import { type CopyArchive, readArchive } from "./stack-archive.js";
import { type Docker, READ_TIMEOUT_MS } from "./stacks.js";

const MAX_ENTRIES = 1000;
const MAX_FILE_BYTES = 512 * 1024;
const BINARY_PROBE_BYTES = 8 * 1024;
type Entry = StackFiles["entries"][number];

// One level, including dot files, even in a BusyBox image. The requested path is always $1, never shell source.
// stat's mode in hex avoids localized file types. NUL separates the names and link targets, which may contain
// spaces, tabs or newlines. One extra entry tells an exactly full directory from one that had to be cut.
// A directory the container's user may enter but not read matches no names, so it fails here rather than look empty.
export const DIRECTORY_SCRIPT = `set -e
cd "$1"
[ -r . ]
n=0
for f in ./* ./.[!.]* ./..?*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    stat -c '%f %s %Y' "$f"
    printf '%s\\0' "\${f#./}"
    if [ -L "$f" ]; then readlink "$f"; fi
    printf '\\0'
    n=$((n+1))
    if [ "$n" -gt ${MAX_ENTRIES} ]; then break; fi
done`;

const listing = (path: string, entries: Entry[], truncated: boolean): StackFiles => ({
    path,
    entries: entries.toSorted((a, b) => Number(b.kind === "dir") - Number(a.kind === "dir") || a.name.localeCompare(b.name)).slice(0, MAX_ENTRIES),
    truncated: truncated || entries.length > MAX_ENTRIES,
});

const kindOf = (mode: number): Entry["kind"] => {
    switch (mode & 0xf000) {
        case 0x4000:
            return "dir";
        case 0x8000:
            return "file";
        case 0xa000:
            return "link";
        default:
            return "other";
    }
};

// A tool with a different stat format is like a missing one. Fall back to the engine's own archive.
export const parseDirectory = (path: string, stdout: string): StackFiles | undefined => {
    const parts = stdout.split("\0", 2 * (MAX_ENTRIES + 1) + 1);
    if (parts.pop() !== "" || parts.length % 2 !== 0) {
        return undefined;
    }
    const entries: Entry[] = [];
    for (let i = 0; i < parts.length; i += 2) {
        const match = /^([a-f0-9]+) (\d+) (-?\d+)\n([^/]+)$/i.exec(parts[i] ?? "");
        if (match?.[4] === undefined || match[4] === "." || match[4] === "..") {
            return undefined;
        }
        const kind = kindOf(Number.parseInt(match[1] ?? "", 16));
        const entry: Entry = { name: match[4], kind, size: Number(match[2]), modifiedAt: Number(match[3]) * 1000 };
        if (kind === "link") {
            entry.target = parts[i + 1]?.replace(/\n$/, "");
        }
        entries.push(entry);
    }
    return listing(path, entries, false);
};

const archiveKind = (type: Header["type"]): Entry["kind"] => {
    switch (type) {
        case "directory":
            return "dir";
        case "symlink":
        case "link":
            return "link";
        case "file":
            return "file";
        default:
            return "other";
    }
};

export const stackFiles = async (id: string, state: string, path: string, docker: Docker, copy: CopyArchive): Promise<StackFiles> => {
    const deadline = Date.now() + READ_TIMEOUT_MS;
    if (state === "running") {
        const result = await docker(["exec", id, "sh", "-c", DIRECTORY_SCRIPT, "sh", path], { timeoutMs: READ_TIMEOUT_MS });
        if (result.status === 0) {
            const files = parseDirectory(path, result.stdout);
            if (files !== undefined) {
                return files;
            }
        }
    }

    // Docker wraps the children under the requested directory. For / or a trailing /. the archive can start with
    // the children themselves, with no "." directory marker.
    const entries: Entry[] = [];
    let root: string | undefined = /^\/+$/.test(path) || path.endsWith("/.") ? "" : undefined;
    const truncated = await readArchive(copy, id, path, Math.max(1, deadline - Date.now()), {
        header: ({ name, type, linkname, mtime, size }) => {
            const member = name
                .split("/")
                .filter((part) => part !== "" && part !== ".")
                .join("/");
            if (root === undefined) {
                if (type !== "directory") {
                    throw new Error(`"${path}" is not a directory in this container.`);
                }
                root = member === "" ? "" : `${member}/`;
                return true;
            }
            const child = member.slice(root.length);
            if (!member.startsWith(root) || child === "" || child === ".." || child.includes("/")) {
                return true;
            }
            if (entries.length === MAX_ENTRIES) {
                return false;
            }
            const kind = archiveKind(type);
            const entry: Entry = { name: child, kind, size, modifiedAt: mtime.getTime() };
            if (kind === "link") {
                entry.target = linkname;
            }
            entries.push(entry);
            return true;
        },
    });
    if (root === undefined) {
        throw new Error("Docker did not return a directory header.");
    }
    return listing(path, entries, truncated);
};

export const filePreview = (path: string, size: number, bytes: Buffer): StackFile => {
    const truncated = size > bytes.length;
    const binary = { path, size, binary: true, truncated };
    if (bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
        return binary;
    }
    try {
        // At the cap a UTF-8 character may be incomplete. Omit that last character, but reject malformed text.
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes, { stream: truncated });
        return { path, size, binary: false, text, truncated };
    } catch {
        return binary;
    }
};

export const stackFile = async (id: string, path: string, copy: CopyArchive): Promise<StackFile> => {
    const chunks: Buffer[] = [];
    let size: number | undefined;
    let kept = 0;
    await readArchive(copy, id, path, READ_TIMEOUT_MS, {
        header: (header) => {
            if (header.type === "directory") {
                throw new Error(`"${path}" is a directory in this container.`);
            }
            if (size !== undefined || header.type !== "file") {
                throw new Error(`"${path}" is not a regular file in this container.`);
            }
            size = header.size;
            return true;
        },
        data: (chunk) => {
            const part = chunk.subarray(0, MAX_FILE_BYTES - kept);
            chunks.push(part);
            kept += part.length;
            return kept < MAX_FILE_BYTES;
        },
    });
    if (size === undefined || kept < Math.min(size, MAX_FILE_BYTES)) {
        throw new Error("Docker did not return the requested file.");
    }
    return filePreview(path, size, Buffer.concat(chunks));
};
