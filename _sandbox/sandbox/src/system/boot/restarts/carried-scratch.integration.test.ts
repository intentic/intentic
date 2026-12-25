import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pino } from "pino";
import { carryScratch, putScratchBack, scratchPutBack } from "./carried-scratch.js";

/* What the agents keep in /tmp, over a stop that replaces the container: copied to the history volume at the stop, put
   back at the next boot. The second /tmp stands for the new container's. */

const logger = pino({ level: "silent" });
const DAY = 24 * 3_600_000;

const setup = async (): Promise<{ history: string; carried: string; before: string; after: string }> => {
    const root = await mkdtemp(join(tmpdir(), "carried-scratch-"));
    const [history, before, after] = [join(root, "history"), join(root, "before"), join(root, "after")];
    await Promise.all([history, before, after].map((dir) => mkdir(dir)));
    return { history, carried: join(history, "cache/carried-scratch"), before, after };
};

test("a rebuild's scratch comes back as it was, and the copies go", async () => {
    const { history, carried, before, after } = await setup();
    await mkdir(join(before, "camp/notes"), { recursive: true });
    await writeFile(join(before, "camp/notes/plan.md"), "step 3 is next");
    await writeFile(join(before, "camp/run.sh"), "#!/bin/sh\n");
    await chmod(join(before, "camp/run.sh"), 0o755);
    await symlink("/etc/hostname", join(before, "camp/link"));
    await writeFile(join(before, "measure.py"), "print(1)");
    const then = new Date(Date.now() - DAY);
    await utimes(join(before, "measure.py"), then, then);

    await carryScratch(history, "rebuild", logger, { tmp: before });
    // Some of it is what an agent may have written down of the owner's: the daemon's alone while it waits.
    expect((await lstat(carried)).mode & 0o777).toBe(0o700);
    await rm(before, { recursive: true });
    await putScratchBack(history, logger, after);

    expect(scratchPutBack()).toBe(2);
    expect((await readdir(after)).toSorted()).toEqual(["camp", "measure.py"]);
    expect(await readFile(join(after, "camp/notes/plan.md"), "utf8")).toBe("step 3 is next");
    expect((await lstat(join(after, "camp/run.sh"))).mode & 0o777).toBe(0o755);
    expect(await readlink(join(after, "camp/link"))).toBe("/etc/hostname");
    expect(Math.round((await lstat(join(after, "measure.py"))).mtimeMs / 1_000)).toBe(Math.round(then.getTime() / 1_000));
    expect(existsSync(carried)).toBe(false);
});

test("a stop that keeps the container, or says nothing, carries nothing", async () => {
    const { history, carried, before, after } = await setup();
    await writeFile(join(before, "notes.md"), "x");
    for (const action of ["restart", "stop", undefined]) {
        await carryScratch(history, action, logger, { tmp: before });
    }
    expect(existsSync(carried)).toBe(false);
    await putScratchBack(history, logger, after);
    expect(scratchPutBack()).toBe(0);
    expect(await readdir(after)).toEqual([]);
});

test("the daemon's own directories, a build tree, last week's files and sockets stay behind", async () => {
    const { history, carried, before } = await setup();
    // Holds an endpoint's key while its turn runs.
    await mkdir(join(before, "intentic-pi-abc"));
    await writeFile(join(before, "intentic-pi-abc/auth.json"), "{}");
    await writeFile(join(before, ".hidden"), "x");
    await mkdir(join(before, "target"));
    await writeFile(join(before, "target/lib.rlib"), "");
    await truncate(join(before, "target/lib.rlib"), 33 * 1024 ** 2);
    await writeFile(join(before, "old.log"), "x");
    const old = new Date(Date.now() - 8 * DAY);
    await utimes(join(before, "old.log"), old, old);
    await mkdir(join(before, "sock"));
    const server = createServer().listen(join(before, "sock/s"));
    await new Promise((resolve) => server.once("listening", resolve));
    await mkdir(join(before, "app"));
    await writeFile(join(before, "app/out.txt"), "x");
    const inApp = createServer().listen(join(before, "app/s"));
    await new Promise((resolve) => inApp.once("listening", resolve));

    await carryScratch(history, "update", logger, { tmp: before });
    server.close();
    inApp.close();
    expect((await readdir(carried)).toSorted()).toEqual([".partial", "app"]);
    expect(await readdir(join(carried, "app"))).toEqual(["out.txt"]);
});

test("what /tmp still has is never written over, and a boot that died half way leaves the rest to the next", async () => {
    const { history, before, after } = await setup();
    await writeFile(join(before, "kept.md"), "at the stop");
    await writeFile(join(before, "lost.md"), "at the stop");
    await carryScratch(history, "recreate", logger, { tmp: before });
    await writeFile(join(after, "kept.md"), "newer");
    await putScratchBack(history, logger, after);
    expect(scratchPutBack()).toBe(1);
    expect(await readFile(join(after, "kept.md"), "utf8")).toBe("newer");
    expect(await readFile(join(after, "lost.md"), "utf8")).toBe("at the stop");
});

test("a stop out of time leaves nothing half copied, and what an earlier one carried stays", async () => {
    const { history, before, after } = await setup();
    await writeFile(join(before, "first.md"), "first");
    await carryScratch(history, "rebuild", logger, { tmp: before });
    // The new container never got as far as putting it back, and is replaced too.
    await writeFile(join(after, "second.md"), "second");
    await carryScratch(history, "rebuild", logger, { tmp: after, deadlineMs: 0 });
    const third = join(history, "../third");
    await mkdir(third);
    await putScratchBack(history, logger, third);
    expect(await readdir(third)).toEqual(["first.md"]);
});
