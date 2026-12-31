import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkfifoSync } from "./jailed/mkfifo.testing.js";
import { appendRunFile, makeNamedRunDir, makeRunDir, readRunFile, removeRunFile, replaceRunFile, runDirThere, runFileThere, writeRunFile, writeRunFiles } from "./run-files.js";

// A fenced turn owns its capture dirs as root owns them, so whatever the daemon writes or reads there must not follow a
// link the turn planted, at the file's own name or in place of the dir.

const dirs: string[] = [];
const scratch = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "run-files-"));
    dirs.push(dir);
    return dir;
};
afterEach(() => {
    for (const dir of dirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("writes, appends, renames and reads a run's files, the last bytes when asked", async () => {
    const run = scratch();
    await writeRunFile(run, "out", "first\n");
    await appendRunFile(run, "out", "second\n");
    await replaceRunFile(run, "status", "0\n");
    expect(readFileSync(join(run, "out"), "utf8")).toBe("first\nsecond\n");
    expect((await readRunFile(run, "status")).text).toBe("0\n");
    expect((await readRunFile(run, "out", 7)).text).toBe("second\n");
});

test("a link planted at a file's name is neither written through nor read through", async () => {
    const run = scratch();
    const kept = join(scratch(), "rc");
    writeFileSync(kept, "root's own\n");
    symlinkSync(kept, join(run, "job.json.tmp"));
    symlinkSync(kept, join(run, "out"));
    await expect(writeRunFile(run, "job.json.tmp", '{"command":"$(evil)"}')).rejects.toThrow();
    await expect(appendRunFile(run, "out", "more")).rejects.toThrow();
    await expect(readRunFile(run, "out")).rejects.toThrow();
    expect(readFileSync(kept, "utf8")).toBe("root's own\n");
});

test("a run dir that is itself a link is refused", async () => {
    const elsewhere = scratch();
    writeFileSync(join(elsewhere, "out"), "a hidden file\n");
    const run = join(scratch(), "intentic-run-x");
    symlinkSync(elsewhere, run);
    await expect(readRunFile(run, "out")).rejects.toThrow();
    await expect(writeRunFile(run, "agent", "echo hi")).rejects.toThrow();
    expect(readFileSync(join(elsewhere, "out"), "utf8")).toBe("a hidden file\n");
});

test("writeRunFiles writes several files under one directory open and refuses a planted link", async () => {
    const run = scratch();
    await writeRunFiles(run, [
        { name: "line", content: "echo hi\n" },
        { name: "said", content: "echo hi" },
        { name: "wall", content: "120\n" },
    ]);
    expect((await readRunFile(run, "line")).text).toBe("echo hi\n");
    expect((await readRunFile(run, "said")).text).toBe("echo hi");
    expect((await readRunFile(run, "wall")).text).toBe("120\n");

    const kept = join(scratch(), "secret");
    writeFileSync(kept, "untouched\n");
    symlinkSync(kept, join(run, "caller"));
    await expect(writeRunFiles(run, [{ name: "caller", content: "evil" }])).rejects.toThrow();
    expect(readFileSync(kept, "utf8")).toBe("untouched\n");

    const planted = join(scratch(), "intentic-run-x");
    symlinkSync(run, planted);
    await expect(writeRunFiles(planted, [{ name: "agent", content: "evil" }])).rejects.toThrow();
});

test("a run's dir is its owner's alone", async () => {
    const run = await makeRunDir(scratch());
    expect(statSync(run).mode & 0o777).toBe(0o700);
});

// The daemon's one thread would wait on it for a writer, or a reader, that never comes.
test("a pipe planted at a file's name is refused at once, and is no file that is there", async () => {
    const run = scratch();
    mkfifoSync(join(run, "status"));
    await expect(readRunFile(run, "status")).rejects.toThrow();
    await expect(writeRunFile(run, "status", "0\n")).rejects.toThrow();
    await expect(writeRunFiles(run, [{ name: "status", content: "0\n" }])).rejects.toThrow();
    expect(await runFileThere(run, "status")).toBe(false);
});

test("taking a file out of a run's dir takes a link planted there, never what it points at", async () => {
    const run = scratch();
    const kept = join(scratch(), "kept");
    writeFileSync(kept, "root's own\n");
    symlinkSync(kept, join(run, "input-wait"));
    await removeRunFile(run, "input-wait");
    await removeRunFile(run, "input-wait");
    expect([readdirSync(run), readFileSync(kept, "utf8")]).toEqual([[], "root's own\n"]);
});

test("in a jail's dir, a link in place of any dir above a run's is not walked through, by a read, a write or a new dir", async () => {
    const jail = (): string => {
        const dir = join(scratch(), "sandbox-0a1b2c3d");
        mkdirSync(join(dir, "tmp"), { recursive: true });
        return dir;
    };
    const [mine, theirs] = [jail(), jail()];
    const run = await makeRunDir(join(mine, "tmp"));
    await writeRunFile(run, "out", "mine\n");
    expect([await runDirThere(run), (await readRunFile(run, "out")).text]).toEqual([true, "mine\n"]);

    const name = "intentic-run-job-1";
    await makeNamedRunDir(join(theirs, "tmp", name));
    await writeRunFile(join(theirs, "tmp", name), "out", "theirs\n");
    renameSync(join(mine, "tmp"), join(mine, "aside"));
    symlinkSync(join(theirs, "tmp"), join(mine, "tmp"));
    const through = join(mine, "tmp", name);
    expect([await runDirThere(through), await runFileThere(through, "out")]).toEqual([false, false]);
    await expect(readRunFile(through, "out")).rejects.toThrow();
    await expect(writeRunFile(through, "out", "changed\n")).rejects.toThrow();
    await expect(makeRunDir(join(mine, "tmp"))).rejects.toThrow();
    await expect(makeNamedRunDir(join(mine, "tmp", "intentic-run-job-2"))).rejects.toThrow();
    await expect(readRunFile(join(mine, "aside", "..", "tmp", name), "out")).rejects.toThrow();
    expect([(await readRunFile(join(theirs, "tmp", name), "out")).text, readdirSync(join(theirs, "tmp"))]).toEqual(["theirs\n", [name]]);
});
