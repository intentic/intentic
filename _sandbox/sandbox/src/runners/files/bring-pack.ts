import { type ChildProcess, spawn } from "node:child_process";
import { basename, dirname } from "node:path";
import { PassThrough, type Readable } from "node:stream";
import type { RunnerFilesPack } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { isPrivateFileName } from "../../workspace/layout/git-layout.js";

/* WHAT ONE PATH HOLDS, AND THE TAR OF IT. The walk is `find`'s and the archive is `tar`'s, each a process of its own at
   low priority: a reference clone holds tens of thousands of files, and this sandbox's one thread serves every
   conversation meanwhile. The list is decided here and handed to tar name by name, so what is announced, judged against
   the asked limit and sent is one list. Links travel as links and are never followed. */

interface WalkedEntry {
    // Relative to the asked folder; the file's own name for a single file.
    readonly path: string;
    readonly kind: "file" | "folder" | "link";
    readonly bytes: number;
}

export interface Walked {
    readonly kind: "file" | "folder";
    readonly entries: readonly WalkedEntry[];
    readonly withheld: readonly string[];
    readonly rebuilt: readonly string[];
}

// A walk past this is not one path somebody needs.
const WALK_MAX = 2_000_000;
const WALK_TIMEOUT_MS = 5 * 60_000;
const PACK_TIMEOUT_MS = 60 * 60_000;
const NAMED_MAX = 8;
const POLITE = ["-n", "10"] as const;

const KINDS: Readonly<Record<string, WalkedEntry["kind"]>> = { f: "file", d: "folder", l: "link" };

// The tag a build tool leaves in a folder it can make again (Cargo's target/): https://bford.info/cachedir.
const CACHE_TAG = "CACHEDIR.TAG";
const DOWNLOADED = "node_modules";

const collected = async (child: ChildProcess & { readonly stdout: Readable }, onChunk: (chunk: Buffer) => void): Promise<number | null> => {
    child.stdout.on("data", onChunk);
    return await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", resolve);
    });
};

// Every entry under `real`, one NUL-ended record each: its type, its size, its path. A folder named in `pruned` is
// recorded and not entered.
const findUnder = async (real: string, pruned: readonly string[], signal: AbortSignal | undefined): Promise<{ readonly type: string; readonly bytes: number; readonly path: string }[]> => {
    const prune = pruned.flatMap((name, index) => [...(index === 0 ? [] : ["-o"]), "-name", name]);
    const args = [real, "-mindepth", "1", "(", ...prune, ")", "-prune", "-printf", "p\\t0\\t%P\\0", "-o", "-printf", "%y\\t%s\\t%P\\0"];
    // allow(process-tiers): read as find prints it, tens of megabytes for a large clone, which exec's buffered stdout caps;
    // bounded by its timeout and ended with the request.
    const child = spawn("nice", [...POLITE, "find", ...args], { stdio: ["ignore", "pipe", "ignore"], timeout: WALK_TIMEOUT_MS, ...(signal === undefined ? {} : { signal }) });
    const found: { type: string; bytes: number; path: string }[] = [];
    let rest: Buffer = Buffer.alloc(0);
    const code = await collected(child, (chunk) => {
        const text = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
        let from = 0;
        for (let end = text.indexOf(0, from); end !== -1; end = text.indexOf(0, from)) {
            const [type = "", bytes = "0", ...path] = text.toString("utf8", from, end).split("\t");
            found.push({ type, bytes: Number(bytes), path: path.join("\t") });
            from = end + 1;
        }
        rest = text.subarray(from);
        if (found.length > WALK_MAX) {
            child.kill();
        }
    });
    // An exit of its own that is not 0 is a folder it could not read or one gone meanwhile: the rest was still walked.
    if (code === null) {
        throw new Error(found.length > WALK_MAX ? `it holds over ${WALK_MAX.toLocaleString("en")} files: ask for a folder inside it` : "walking it took too long: ask for a folder inside it");
    }
    return found;
};

// The entry itself and each folder above it, nearest last.
const lineage = (path: string): string[] => {
    const parts = path.split("/");
    return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
};

/**
 * What the folder at `real` holds to be brought over: `git` false leaves out every `.git`, `have` everything the asker
 * already has. Left out and named apart: files that hold keys by their name, and folders a tool downloads or builds.
 */
export const walkFolder = async (
    real: string,
    { git, have = [], signal }: { readonly git: boolean; readonly have?: readonly string[] | undefined; readonly signal?: AbortSignal | undefined },
): Promise<Walked> => {
    const found = await findUnder(real, [DOWNLOADED, ...(git ? [] : [".git"])], signal);
    const built = new Set(found.flatMap(({ type, path }) => (type === "f" && basename(path) === CACHE_TAG && path.includes("/") ? [dirname(path)] : [])));
    const held = new Set(have);
    const entries: WalkedEntry[] = [];
    const withheld: string[] = [];
    const rebuilt = found.flatMap(({ type, path }) => (type === "p" && basename(path) === DOWNLOADED ? [path] : []));
    for (const { type, bytes, path } of found) {
        const kind = KINDS[type];
        const above = kind === undefined ? [] : lineage(path);
        if (kind === undefined || above.some((step) => built.has(step) || held.has(step))) {
            continue;
        }
        if (kind !== "folder" && isPrivateFileName(basename(path))) {
            withheld.push(path);
            continue;
        }
        entries.push({ path, kind, bytes: kind === "file" ? bytes : 0 });
    }
    return { kind: "folder", entries, withheld, rebuilt: [...rebuilt, ...built] };
};

export const bytesOf = (entries: readonly WalkedEntry[]): number => entries.reduce((sum, { bytes }) => sum + bytes, 0);

const some = (names: readonly string[]): { count: number; names: string[] } => ({ count: names.length, names: names.slice(0, NAMED_MAX).map((name) => name.slice(0, 200)) });

/** What a pack is announced as, before its first byte. */
export const packOf = ({ kind, entries, withheld, rebuilt }: Walked): RunnerFilesPack => ({
    kind,
    files: entries.filter((entry) => entry.kind !== "folder").length,
    bytes: bytesOf(entries),
    withheld: some(withheld),
    rebuilt: some(rebuilt),
});

/** Where a walk's bytes are: its git history, and its largest direct children, largest first. */
export const weightOf = (entries: readonly WalkedEntry[]): { readonly gitBytes: number; readonly children: readonly (readonly [string, number])[] } => {
    const children = new Map<string, number>();
    let gitBytes = 0;
    for (const { path, bytes } of entries) {
        const parts = path.split("/");
        const [top = path] = parts;
        children.set(top, (children.get(top) ?? 0) + bytes);
        gitBytes += parts.includes(".git") ? bytes : 0;
    }
    return { gitBytes, children: [...children].toSorted((left, right) => right[1] - left[1]).slice(0, NAMED_MAX) };
};

/**
 * The walked entries as a zstd tar, at the pace the reader takes it; a reader that goes away ends tar. A file changed or
 * gone since the walk is packed as it stands or left out; any other failure breaks the stream off, so a short archive
 * never reads as a whole one.
 */
export const packEntries = (real: string, walked: Walked, onFailure: (why: string) => void): PassThrough => {
    const out = new PassThrough();
    const from = walked.kind === "file" ? dirname(real) : real;
    // allow(process-tiers): an archive streamed as tar writes it, which exec's buffered stdout cannot do; it lives as long
    // as the response, and its reader going away or the timeout ends it.
    const child = spawn(
        "nice",
        [...POLITE, "tar", "--create", "--zstd", "--no-recursion", "--ignore-failed-read", "--owner=0", "--group=0", "--numeric-owner", `--directory=${from}`, "--null", "--verbatim-files-from", "--files-from=-"],
        { stdio: ["pipe", "pipe", "pipe"], timeout: PACK_TIMEOUT_MS },
    );
    let said = "";
    child.stderr.on("data", (chunk: Buffer) => {
        said = said.length < 2000 ? said + chunk.toString() : said;
    });
    child.stdout.pipe(out, { end: false });
    child.once("error", (error) => out.destroy(error));
    child.once("close", (code) => {
        // 1: some file changed as it was read, or went away (tar's own "some files differ").
        if (code === 0 || code === 1) {
            out.end();
            return;
        }
        if (!out.destroyed) {
            onFailure(said);
            out.destroy(new Error("tar did not finish the archive"));
        }
    });
    out.once("close", () => {
        if (!out.readableEnded) {
            child.kill();
        }
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(walked.entries.map(({ path }) => `${path}\0`).join(""));
    return out;
};
