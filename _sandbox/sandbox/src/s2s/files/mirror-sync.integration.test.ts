import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { S2S_FILES_BYTES_MAX, S2sFilesReadInputSchema, S2sGrantsSchema, type S2sCallMethod, type S2sFileReadAnswer } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { createWorkspaceTrash } from "../../workspace/files/trash/workspace-trash.js";
import type { CallContact, CallResult } from "../calls/call-client.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import type { MirrorRecord } from "./mirror-store.js";
import { clearMirror, type MirrorSyncDeps, syncMirror } from "./mirror-sync.js";

// A mirror is what the sharing sandbox lists and nothing else: files fetched once and kept while their hash holds, its
// own files replaced or removed as the listing moves, anything changed or put there by hand moved to the trash, a
// refusal emptying it, and a listing it cannot hold leaving it as it was.

const sha = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const text = (value: string): Buffer => Buffer.from(value, "utf8");

// The sharing sandbox, faked: what it holds, how it answers, and how many reads it was asked.
interface Brain {
    readonly files: Map<string, Buffer>;
    reads: number;
    refuse?: number | undefined;
    truncated?: boolean;
    // Extra paths it lists, as a hostile or broken one might.
    odd?: string[] | undefined;
    // Its reads answer another hash than it listed, as a file changed between the two would.
    moving?: boolean;
}

const readsOf = (brain: Brain, input: unknown): S2sFileReadAnswer[] => {
    let budget = S2S_FILES_BYTES_MAX;
    const answers: S2sFileReadAnswer[] = [];
    for (const read of S2sFilesReadInputSchema.parse(input).reads) {
        const bytes = brain.files.get(read.path);
        if (bytes === undefined) {
            answers.push({ path: read.path, present: false });
            continue;
        }
        const from = Math.min(read.offset ?? 0, bytes.length);
        const part = bytes.subarray(from, from + Math.min(read.length ?? budget, budget));
        budget -= part.length;
        answers.push({ path: read.path, present: true, size: bytes.length, sha256: brain.moving === true ? "0".repeat(64) : sha(bytes), offset: from, data: part.toString("base64") });
        if (budget === 0) {
            break;
        }
    }
    return answers;
};

const callOf =
    (brain: Brain): CallContact =>
    async (_row, method, input) => {
        let answer: CallResult<S2sCallMethod>;
        if (brain.refuse !== undefined) {
            answer = { ok: false, status: brain.refuse, message: brain.refuse === 403 ? "this sandbox has not granted yours files" : "unreachable" };
        } else if (method === "files.list") {
            const files = [...brain.files].map(([path, bytes]) => ({ path, size: bytes.length, sha256: sha(bytes) }));
            const odd = (brain.odd ?? []).map((path) => ({ path, size: 1, sha256: sha(text("x")) }));
            answer = { ok: true, value: { folders: ["docs"], writable: [], files: [...files, ...odd], truncated: brain.truncated === true } };
        } else {
            brain.reads += 1;
            answer = { ok: true, value: { files: readsOf(brain, input) } };
        }
        // SAFETY: each method is answered with its own output's shape above.
        return answer as CallResult<typeof method>;
    };

const ROW = unstubbed<ContactRow>("row", { id: "brain-1", theirGrants: S2sGrantsSchema.parse({ files: { folders: ["docs"] } }) });

const setup = (files: Record<string, Buffer>) => {
    const root = mkdtempSync(join(tmpdir(), "mirror-"));
    const brain: Brain = { files: new Map(Object.entries(files)), reads: 0 };
    const trashDir = join(root, "trash");
    const trash = createWorkspaceTrash(trashDir);
    const deps: MirrorSyncDeps = { root, call: callOf(brain), trash: trash.put, now: () => 1000 };
    let held: MirrorRecord | undefined;
    const sync = async () => {
        const synced = await syncMirror(deps, { row: ROW, dir: "brain", held });
        held = synced.record;
        return synced;
    };
    const at = (path: string): string => join(root, "refs", "mirrors", "brain", path);
    const put = (path: string, value: string): void => {
        mkdirSync(dirname(at(path)), { recursive: true });
        writeFileSync(at(path), value);
    };
    const trashed = (): number => (existsSync(trashDir) ? readdirSync(trashDir).length : 0);
    return { root, brain, deps, sync, at, put, trashed, held: () => held };
};

const cleanups: string[] = [];
afterEach(() => {
    for (const root of cleanups.splice(0)) {
        rmSync(root, { recursive: true, force: true });
    }
});
// Each file as text, unless given as bytes.
const made = (files: Record<string, string>, bytes: Record<string, Buffer> = {}) => {
    const one = setup({ ...Object.fromEntries(Object.entries(files).map(([path, value]) => [path, text(value)])), ...bytes });
    cleanups.push(one.root);
    return one;
};

test("a first sync fetches every listed file; the next fetches none that did not change", async () => {
    const mirror = made({ "docs/a.md": "alpha", "docs/sub/b.txt": "bee" });
    expect(await mirror.sync()).toMatchObject({ again: false, record: { status: { state: "synced", dir: "refs/mirrors/brain", files: 2, bytes: 8, syncedAt: 1000 } } });
    expect(readFileSync(mirror.at("docs/a.md"), "utf8")).toBe("alpha");
    expect(readFileSync(mirror.at("docs/sub/b.txt"), "utf8")).toBe("bee");
    expect(mirror.brain.reads).toBe(1);
    await mirror.sync();
    expect(mirror.brain.reads).toBe(1);
});

test("a changed file is replaced and an unlisted one removed; a copy changed here, a stray and a link go to the trash", async () => {
    const mirror = made({ "docs/a.md": "alpha", "docs/sub/b.txt": "bee", "docs/c.md": "sea" });
    await mirror.sync();
    mirror.brain.files.set("docs/a.md", text("alpha 2"));
    mirror.brain.files.delete("docs/sub/b.txt");
    mirror.put("docs/c.md", "edited here");
    mirror.put("docs/stray.md", "mine");
    symlinkSync("/etc/passwd", mirror.at("docs/link"));
    const synced = await mirror.sync();
    expect(synced.record.status).toMatchObject({ state: "synced", files: 2, reverted: 3 });
    expect(readFileSync(mirror.at("docs/a.md"), "utf8")).toBe("alpha 2");
    expect(readFileSync(mirror.at("docs/c.md"), "utf8")).toBe("sea");
    expect(existsSync(mirror.at("docs/sub"))).toBe(false);
    expect(existsSync(mirror.at("docs/stray.md"))).toBe(false);
    expect(mirror.trashed()).toBe(3);
});

test("a record lost keeps every file whose bytes still match, and fetches only the rest", async () => {
    const mirror = made({ "docs/a.md": "alpha", "docs/b.md": "bee" });
    mirror.put("docs/a.md", "alpha");
    mirror.put("docs/b.md", "stale");
    expect((await mirror.sync()).record.status).toMatchObject({ state: "synced", files: 2, reverted: 1 });
    expect(readFileSync(mirror.at("docs/b.md"), "utf8")).toBe("bee");
});

test("a refusal empties the mirror: its own files removed, one changed here to the trash", async () => {
    const mirror = made({ "docs/a.md": "alpha", "docs/b.md": "bee" });
    await mirror.sync();
    mirror.put("docs/b.md", "edited here");
    mirror.brain.refuse = 403;
    const synced = await mirror.sync();
    expect(synced.record).toEqual({
        contact: "brain-1",
        grant: { folders: ["docs"], write: false },
        files: {},
        status: { state: "refused", files: 0, bytes: 0, error: "this sandbox has not granted yours files", reverted: 1 },
    });
    expect(existsSync(mirror.at(""))).toBe(false);
    expect(mirror.trashed()).toBe(1);
});

test("an unreachable sandbox, or a listing a mirror cannot hold, leaves the mirror as it was", async () => {
    const mirror = made({ "docs/a.md": "alpha" });
    await mirror.sync();
    mirror.brain.refuse = 502;
    expect((await mirror.sync()).record.status).toMatchObject({ state: "unreachable", dir: "refs/mirrors/brain", files: 1, syncedAt: 1000, error: "unreachable" });
    mirror.brain.refuse = undefined;
    for (const odd of ["../escape.md", "docs/a.md/inner", "docs/.git/config", "docs\\win.md"]) {
        mirror.brain.odd = [odd];
        expect((await mirror.sync()).record.status).toMatchObject({ state: "failed", files: 1, error: expect.stringContaining("cannot hold") });
    }
    mirror.brain.odd = undefined;
    mirror.brain.truncated = true;
    expect((await mirror.sync()).record.status).toMatchObject({ state: "too-large", files: 1 });
    expect(readFileSync(mirror.at("docs/a.md"), "utf8")).toBe("alpha");
    expect(existsSync(join(mirror.root, "refs", "escape.md"))).toBe(false);
});

test("a file larger than one answer arrives a part at a time and is written only whole", async () => {
    const big = Buffer.alloc(S2S_FILES_BYTES_MAX + 1000, 7);
    const mirror = made({ "docs/small.md": "s" }, { "docs/big.bin": big });
    expect((await mirror.sync()).record.status).toMatchObject({ state: "synced", files: 2 });
    expect(sha(readFileSync(mirror.at("docs/big.bin")))).toBe(sha(big));
    expect(mirror.brain.reads).toBeGreaterThanOrEqual(3);
    expect(readdirSync(join(mirror.root, "refs", "mirrors", ".staging"))).toEqual([]);
});

test("a file that changed over there mid-fetch is not written, and another sync is due", async () => {
    const mirror = made({ "docs/a.md": "alpha" });
    mirror.brain.moving = true;
    expect(await mirror.sync()).toMatchObject({ again: true, record: { status: { state: "syncing", files: 0 } } });
    expect(existsSync(mirror.at("docs/a.md"))).toBe(false);
    mirror.brain.moving = false;
    expect((await mirror.sync()).record.status).toMatchObject({ state: "synced", files: 1 });
});

test("a mirror cleared removes its own files and folder, and never follows a link where refs/mirrors should be", async () => {
    const mirror = made({ "docs/a.md": "alpha" });
    await mirror.sync();
    expect(await clearMirror(mirror.deps, "brain", mirror.held()?.files ?? {})).toBe(0);
    expect(existsSync(mirror.at(""))).toBe(false);

    const elsewhere = mkdtempSync(join(tmpdir(), "elsewhere-"));
    cleanups.push(elsewhere);
    mkdirSync(join(elsewhere, "brain"));
    writeFileSync(join(elsewhere, "brain", "keep.md"), "not a mirror's");
    rmSync(join(mirror.root, "refs", "mirrors"), { recursive: true });
    symlinkSync(elsewhere, join(mirror.root, "refs", "mirrors"));
    expect(await clearMirror(mirror.deps, "brain", {})).toBe(0);
    expect(readFileSync(join(elsewhere, "brain", "keep.md"), "utf8")).toBe("not a mirror's");
    // A failure here, not the contact's: the sync throws, and the mirrors record it as `failed` (mirrors.ts).
    await expect(mirror.sync()).rejects.toThrow("refs/mirrors is not a folder here");
});

test("a link where the mirror's folder should be is moved aside, never followed", async () => {
    const mirror = made({ "docs/a.md": "alpha" });
    const elsewhere = mkdtempSync(join(tmpdir(), "elsewhere-"));
    cleanups.push(elsewhere);
    writeFileSync(join(elsewhere, "keep.md"), "not a mirror's");
    mkdirSync(join(mirror.root, "refs", "mirrors"), { recursive: true });
    symlinkSync(elsewhere, mirror.at(""));
    expect(await clearMirror(mirror.deps, "brain", {})).toBe(1);
    expect(readFileSync(join(elsewhere, "keep.md"), "utf8")).toBe("not a mirror's");
    symlinkSync(elsewhere, mirror.at(""));
    expect((await mirror.sync()).record.status).toMatchObject({ state: "synced", files: 1, reverted: 1 });
    expect(readFileSync(join(elsewhere, "keep.md"), "utf8")).toBe("not a mirror's");
    expect(readFileSync(mirror.at("docs/a.md"), "utf8")).toBe("alpha");
});
