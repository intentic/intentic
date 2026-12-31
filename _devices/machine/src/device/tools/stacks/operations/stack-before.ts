import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, link, lstat, mkdir, open, readdir, readFile, readlink, rm, rmdir, symlink, unlink } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { mapPool } from "@intentic/base/async";
import { errorMessage, isMissing, undefinedIfMissing } from "@intentic/base/errors";
import { readJsonIfExists, renameOver, syncDirectories, writeFileAtomic } from "@intentic/base/fs";
import { z } from "zod";
import { applyStep, type CopyStep, DEPLOY_RECORD, type DeployRecord, readDeployRecord, STACK_STATE_DIR } from "../stack-folder.js";
import { DOCKER_DIR, ENV_FILE, envDigestAt, PINS_FILE, stateDir } from "../stack-state.js";

/* WHAT A STACK'S FOLDER HELD BEFORE AN OPERATION TOUCHED IT, kept in `.intentic-stack/before/` until the operation is over:
   each file the deploy replaces, the names of the ones it adds, and the stack's own state (its `.env`, registry logins,
   image pins and deploy record). It is whole and on the disk before the first file changes, so putting it back needs
   nothing but this folder, and can be done again from the start if it is cut off too.

   No secret is written anywhere new. The `.env` there before is kept as another name of the very same file (a hard link,
   or the file moved where the disk has none), and the logins' folder is moved, not copied; both go when the operation
   ends. The folder is 0700 in the stack's own 0700 state folder, which no copy from a repository writes. */

const BEFORE_DIR = "before";
const JOURNAL = "journal.json";

// One thing the deploy changes among the repository's files, by its path in the stack's folder.
const ChangeSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("folder"), path: z.string() }),
    // `saved`: the replaced file's name in `files/`; none for a file that was not there.
    z.object({ kind: z.literal("file"), path: z.string(), saved: z.string().optional() }),
    // `was`: what the replaced link led to.
    z.object({ kind: z.literal("link"), path: z.string(), was: z.string().optional() }),
]);
type Change = z.infer<typeof ChangeSchema>;

const JournalSchema = z.object({
    operation: z.string(),
    // Whether the stack's folder, and its state folder, were made for this deploy.
    madeFolder: z.boolean(),
    madeState: z.boolean(),
    changes: z.array(ChangeSchema),
    // The digest of the `.env` the deploy brings; none when it leaves the `.env` alone.
    bringsEnv: z.string().optional(),
    hadEnv: z.boolean(),
    hadLogins: z.boolean(),
    hadPins: z.boolean(),
    hadRecord: z.boolean(),
});
type Journal = z.infer<typeof JournalSchema>;

const beforeDir = (dir: string): string => join(dir, STACK_STATE_DIR, BEFORE_DIR);
const inFolder = (dir: string, path: string): string => join(dir, ...path.split("/"));
const isThere = async (path: string): Promise<boolean> => (await lstat(path).catch(undefinedIfMissing)) !== undefined;

const sha256Of = async (path: string): Promise<string> => {
    const hash = createHash("sha256");
    for await (const piece of createReadStream(path)) {
        hash.update(piece);
    }
    return hash.digest("hex");
};

// Whether the file at `to` is already the one at `from`, its mode included.
const sameFile = async (from: string, to: string): Promise<boolean> => {
    const [a, b] = await Promise.all([lstat(from), lstat(to).catch(undefinedIfMissing)]);
    if (b === undefined || !b.isFile() || a.size !== b.size || (a.mode & 0o777) !== (b.mode & 0o777)) {
        return false;
    }
    return (await sha256Of(from)) === (await sha256Of(to));
};

// The steps that would change something, so what is kept, and what could be cut off half-way, is no more than that.
export const changingSteps = async (steps: readonly CopyStep[]): Promise<readonly CopyStep[]> => {
    const changing: CopyStep[] = [];
    for (const step of steps) {
        if (step.kind === "file" && (await sameFile(step.from, step.to))) {
            continue;
        }
        if (step.kind === "link" && step.replaces && (await readlink(step.to)) === step.target) {
            continue;
        }
        changing.push(step);
    }
    return changing;
};

// The bytes at `path` on the disk, not only in the cache a power cut loses. Opened to write, which Windows asks for.
const flushed = async (path: string): Promise<void> => {
    try {
        const handle = await open(path, "r+");
        try {
            await handle.sync();
        } finally {
            await handle.close();
        }
    } catch (error) {
        // a file this agent may read but not write (0444 in the repository) was written by the copy all the same, and a
        // filesystem that cannot flush one has no better answer to give
        if (isMissing(error)) {
            throw error;
        }
    }
};

const FLUSHES_AT_ONCE = 8;
// Everything the deploy wrote under `dir`, on the disk, before the operation is written down as past it.
export const flushPlaced = async (dir: string, steps: readonly CopyStep[], state: readonly string[]): Promise<void> => {
    const files = [...steps.filter((step) => step.kind === "file").map((step) => step.to), ...state];
    await mapPool(files, FLUSHES_AT_ONCE, flushed);
    await syncDirectories(new Set([...steps.map((step) => dirname(step.to)), ...state.map((path) => dirname(path))]), { upTo: dir });
};

const pathIn = (dir: string, to: string): string => relative(dir, to).split(sep).join("/");

const keptChange = async (dir: string, files: string, step: CopyStep, index: number): Promise<Change> => {
    const path = pathIn(dir, step.to);
    if (step.kind === "folder") {
        return { kind: "folder", path };
    }
    if (step.kind === "link") {
        return step.replaces ? { kind: "link", path, was: await readlink(step.to) } : { kind: "link", path };
    }
    if (!(await isThere(step.to))) {
        return { kind: "file", path };
    }
    const saved = String(index);
    // shares the blocks where the disk can, and takes the file's mode with it
    await copyFile(step.to, join(files, saved), constants.COPYFILE_FICLONE);
    await flushed(join(files, saved));
    return { kind: "file", path, saved };
};

// The `.env` there now under a second name. Not every disk has hard links: there it is moved when the new one is written
// (`setAside`), never copied.
const heldEnv = async (dir: string, before: string): Promise<void> => {
    // without a link there is nothing under the second name, which is how `setAside` knows to move it
    await link(join(dir, ENV_FILE), join(before, ENV_FILE)).catch(() => undefined);
};

// Writes down what the folder holds of everything `steps` and the stack's state change, all of it on the disk when this
// answers. Nothing outside `before/` has changed by then.
export const saveBefore = async (dir: string, steps: readonly CopyStep[], operation: string, bringsEnv: string | undefined): Promise<void> => {
    const madeFolder = !(await isThere(dir));
    await mkdir(dir, { recursive: true });
    const state = join(dir, STACK_STATE_DIR);
    const madeState = !(await isThere(state));
    await stateDir(dir, true);
    const before = beforeDir(dir);
    // One left by an operation that ended is no longer anybody's.
    await rm(before, { recursive: true, force: true });
    const files = join(before, "files");
    await mkdir(files, { recursive: true, mode: 0o700 });
    const changes: Change[] = [];
    for (const [index, step] of steps.entries()) {
        changes.push(await keptChange(dir, files, step, index));
    }
    const hadEnv = bringsEnv !== undefined && (await isThere(join(dir, ENV_FILE)));
    if (hadEnv) {
        await heldEnv(dir, before);
    }
    const [hadLogins, hadPins, hadRecord] = await Promise.all([isThere(join(state, DOCKER_DIR)), isThere(join(state, PINS_FILE)), isThere(join(dir, DEPLOY_RECORD))]);
    for (const [had, from, name] of [
        [hadPins, join(state, PINS_FILE), PINS_FILE],
        [hadRecord, join(dir, DEPLOY_RECORD), DEPLOY_RECORD],
    ] as const) {
        if (had) {
            await copyFile(from, join(before, name));
            await flushed(join(before, name));
        }
    }
    await syncDirectories([files, before]);
    const journal: Journal = { operation, madeFolder, madeState, changes, bringsEnv, hadEnv, hadLogins, hadPins, hadRecord };
    // Last, and only once everything it names is there: a folder without it is one nothing was changed under.
    await writeFileAtomic(join(before, JOURNAL), `${JSON.stringify(journal)}\n`, 0o600, { durable: true, syncUpTo: dirname(dir) });
};

const readJournal = async (dir: string, operation: string): Promise<Journal | undefined> => {
    const journal = await readJsonIfExists(join(beforeDir(dir), JOURNAL), JournalSchema);
    return journal?.operation === operation ? journal : undefined;
};

// The secrets there before, out of the way of the new ones: just before those are written, so a compose command never
// meets a folder without them for longer than that.
export const setAside = async (dir: string, operation: string): Promise<void> => {
    const journal = await readJournal(dir, operation);
    if (journal === undefined) {
        throw new Error(`what ${dir} held before this deploy is not written down, so nothing in it is changed`);
    }
    const before = beforeDir(dir);
    if (journal.hadEnv && !(await isThere(join(before, ENV_FILE)))) {
        await renameOver(join(dir, ENV_FILE), join(before, ENV_FILE));
    }
    if (journal.hadLogins && !(await isThere(join(before, DOCKER_DIR)))) {
        await renameOver(join(dir, STACK_STATE_DIR, DOCKER_DIR), join(before, DOCKER_DIR));
    }
    await syncDirectories([before]);
};

const removeEmpty = async (path: string): Promise<void> => {
    // a folder a container has put something in since stays, and so does one already gone
    await rmdir(path).catch(() => undefined);
};

const undoChange = async (dir: string, change: Change): Promise<void> => {
    const to = inFolder(dir, change.path);
    if (change.kind === "folder") {
        await removeEmpty(to);
        return;
    }
    const there = await lstat(to).catch(undefinedIfMissing);
    if (change.kind === "link") {
        if (there?.isSymbolicLink() === true) {
            await unlink(to);
        }
        if (change.was !== undefined) {
            await symlink(change.was, to);
        }
        return;
    }
    if (change.saved === undefined) {
        if (there?.isFile() === true) {
            await unlink(to);
        }
        return;
    }
    const saved = join(beforeDir(dir), "files", change.saved);
    if (!(await sameFile(saved, to))) {
        // in place, as the deploy wrote it: a service that mounts this one file keeps seeing it
        await applyStep({ kind: "file", from: saved, to });
        await flushed(to);
    }
};

const putBackSecrets = async (dir: string, journal: Journal): Promise<void> => {
    const before = beforeDir(dir);
    if (journal.hadEnv && (await isThere(join(before, ENV_FILE)))) {
        await renameOver(join(before, ENV_FILE), join(dir, ENV_FILE));
    }
    if (!journal.hadEnv && journal.bringsEnv !== undefined && (await envDigestAt(join(dir, ENV_FILE))) === journal.bringsEnv) {
        await unlink(join(dir, ENV_FILE));
    }
    const logins = join(dir, STACK_STATE_DIR, DOCKER_DIR);
    if (!journal.hadLogins || (await isThere(join(before, DOCKER_DIR)))) {
        // the logins this deploy brought; `rm` removes a link where it finds one, never what it leads to
        await rm(logins, { recursive: true, force: true });
    }
    if (journal.hadLogins && (await isThere(join(before, DOCKER_DIR)))) {
        await renameOver(join(before, DOCKER_DIR), logins);
    }
};

// Everything in the folder as it was: safe to run again from the start, whatever the last try got to. Fails naming every
// path that could not be put back, having tried them all.
export const putBack = async (dir: string, operation: string): Promise<void> => {
    const journal = await readJournal(dir, operation);
    if (journal === undefined) {
        throw new Error(`what ${dir} held before this deploy is not there any more, so its files stay as they are`);
    }
    const before = beforeDir(dir);
    const failed: string[] = [];
    const attempt = async (what: string, undo: () => Promise<void>): Promise<void> => {
        await undo().catch((error: unknown) => failed.push(`${what} (${errorMessage(error)})`));
    };
    // Backwards: what is in a folder the deploy made goes before the folder does.
    for (const change of journal.changes.toReversed()) {
        await attempt(change.path, async () => await undoChange(dir, change));
    }
    await attempt("its .env and registry logins", async () => await putBackSecrets(dir, journal));
    for (const [had, name, to] of [
        [journal.hadPins, PINS_FILE, join(dir, STACK_STATE_DIR, PINS_FILE)],
        [journal.hadRecord, DEPLOY_RECORD, join(dir, DEPLOY_RECORD)],
    ] as const) {
        await attempt(name, async () => {
            if (had) {
                await writeFileAtomic(to, await readFile(join(before, name)), undefined, { durable: true });
            } else {
                await rm(to, { force: true });
            }
        });
    }
    await syncDirectories(new Set([dir, ...journal.changes.map((change) => dirname(inFolder(dir, change.path)))]), { upTo: dir });
    if (failed.length > 0) {
        throw new Error(`Not everything in ${dir} could be put back as it was: ${failed.slice(0, 10).join("; ")}${failed.length > 10 ? `; and ${failed.length - 10} more` : ""}.`);
    }
};

// The record of the deploy that was there before, as it was kept; undefined where there was none.
export const recordBefore = async (dir: string): Promise<DeployRecord | undefined> => await readDeployRecord(beforeDir(dir));

// The names a write of the stack's own state goes through (base/fs.ts stagingOf). One cut off half-way stays beside its
// target, and may be half of a new `.env`.
const STAGED = /^\.(.+)\.[0-9a-f]{12}\.tmp$/;
const clearStaged = async (folder: string, names: readonly string[]): Promise<void> => {
    for (const entry of (await readdir(folder).catch(undefinedIfMissing)) ?? []) {
        if (names.includes(STAGED.exec(entry)?.[1] ?? "")) {
            await rm(join(folder, entry), { force: true });
        }
    }
};

// What was kept, let go once the operation is over; the folders made for a deploy that was undone go with it, while empty.
export const dropBefore = async (dir: string, operation: string, undone: boolean): Promise<void> => {
    const journal = await readJournal(dir, operation);
    await rm(beforeDir(dir), { recursive: true, force: true });
    const state = join(dir, STACK_STATE_DIR);
    await clearStaged(dir, [ENV_FILE, DEPLOY_RECORD]);
    await clearStaged(state, [PINS_FILE]);
    await clearStaged(join(state, DOCKER_DIR), ["config.json"]);
    if (undone && journal?.madeState !== false) {
        await removeEmpty(state);
    }
    if (undone && journal?.madeFolder !== false) {
        await removeEmpty(dir);
    }
};
