import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readlink, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { CopyKind, CopyListing, PackedItem, PackedTree, Placed } from "../kind.js";
import type { KeptDeps } from "./kept.js";

// WHAT THE ENGINE DOES BETWEEN TWO SANDBOXES, small: an item is packed at one end, its document goes as JSON, its trees are
// staged on the volumes they land on, and it is placed at the other.

const roots: string[] = [];

export const removeEnds = async (): Promise<void> => {
    await Promise.all(roots.splice(0).map(async (dir) => await rm(dir, { recursive: true, force: true })));
};

/** One sandbox's disks: its home, its workspace and its history volume. */
export interface TestEnd {
    readonly home: string;
    readonly workspace: string;
    readonly history: string;
}

export const endAt = async (): Promise<TestEnd> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-copy-ends-"));
    roots.push(dir);
    const end = { home: join(dir, "home"), workspace: join(dir, "work"), history: join(dir, "history") };
    await Promise.all(Object.values(end).map(async (path) => await mkdir(path)));
    return end;
};

export const MARKS = {
    secretMarks: { marker: async () => (name: string, value: string) => createHash("sha256").update(`${name}\0${value}`).digest("hex") },
} as unknown as KeptDeps;

export const LISTING: CopyListing = {
    fingerprint: (...parts) => {
        const digest = createHash("sha256");
        for (const part of parts) {
            digest.update(`${String(part.length)}:`).update(part);
        }
        return digest.digest("hex");
    },
    signal: new AbortController().signal,
};

// One thing of a tree and what is in it, times in whole milliseconds, as an index carries them.
const stage = async (tree: PackedTree, path: string, to: string): Promise<void> => {
    const from = join(tree.from, path);
    const info = await lstat(from);
    if (path !== "" && (await tree.skip?.(path, info.isDirectory())) === true) {
        return;
    }
    if (info.isSymbolicLink()) {
        await symlink(await readlink(from), to);
    } else if (info.isDirectory()) {
        await mkdir(to, { recursive: true, mode: info.mode });
        await Promise.all((await readdir(from)).map(async (name) => await stage(tree, join(path, name), join(to, name))));
    } else if (info.isFile()) {
        await copyFile(from, to);
        const at = Math.round(info.mtimeMs) / 1000;
        await utimes(to, at, at);
    }
};

export interface Carried {
    readonly packed: PackedItem;
    readonly said: readonly string[];
    // Places it, or places it again as after a crash: the same stage, the same kept folder.
    // `buildSteps` is whether the page said it brings some; `replaces` is whether the person picked it knowing one is here.
    readonly place: (signal?: AbortSignal, replaces?: boolean, buildSteps?: boolean) => Promise<Placed>;
}

/** Packs an item and stages it at the other end, as the engine leaves it before `place`. */
export const carry = async (
    from: CopyKind,
    to: { readonly kind: CopyKind; readonly end: TestEnd },
    id: string,
    credentials = true,
): Promise<Carried> => {
    const packed = await from.pack(id, { credentials, signal: LISTING.signal });
    const at = join("copies", createHash("sha256").update(id).digest("hex").slice(0, 12));
    const roomOf = (volume: "workspace" | "history"): string =>
        volume === "workspace" ? join(to.end.workspace, ".intentic/local", at) : join(to.end.history, at);
    const staged = new Map<string, string>();
    for (const tree of packed.trees) {
        const path = join(roomOf(tree.onto), "stage", tree.name);
        await mkdir(dirname(path), { recursive: true });
        await stage(tree, "", path);
        staged.set(tree.name, path);
    }
    await packed.release?.();
    const document: unknown = JSON.parse(JSON.stringify(packed.document));
    const said: string[] = [];
    const place = async (signal = LISTING.signal, replaces = true, buildSteps = true): Promise<Placed> => {
        const placed = await to.kind.place({
            id,
            document,
            tree: (name) => {
                const path = staged.get(name);
                return path !== undefined && existsSync(path) ? path : undefined;
            },
            credentials,
            replaces,
            buildSteps,
            keep: async (volume) => {
                const path = join(roomOf(volume), "keep");
                await mkdir(path, { recursive: true });
                return path;
            },
            say: ({ detail }) => {
                if (detail !== undefined) {
                    said.push(detail);
                }
            },
            signal,
        });
        return JSON.parse(JSON.stringify(placed)) as Placed;
    };
    return { packed, said, place };
};
