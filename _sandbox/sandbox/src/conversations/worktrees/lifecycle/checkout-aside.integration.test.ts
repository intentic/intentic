import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGit, gitInit } from "@intentic/base/git";
import { createLogger } from "../../../logger.js";
import { addWorktree } from "./checkout-aside.js";

const logger = createLogger({ logLevel: "silent", logPretty: false, historyRoot: "" });
const FILES = 240;

let base: string;
let main: string;

const git = async (dir: string, ...args: string[]): Promise<string> => (await defaultGit(dir, args)).stdout.trim();

// More files than git's threshold for checking out in parallel (100), with the kinds it leaves to the main process.
beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "checkout-aside-"));
    main = join(base, "main");
    await gitInit(main);
    for (const folder of ["kept", "left"]) {
        await mkdir(join(main, folder, "deep"), { recursive: true });
        await Promise.all(Array.from({ length: FILES }, (_, n) => writeFile(join(main, folder, "deep", `f${n}.txt`), `${folder} ${n}\n`.repeat(40))));
    }
    await writeFile(join(main, ".gitattributes"), "*.crlf text eol=crlf\n");
    await writeFile(join(main, "kept", "windows.crlf"), "one\r\ntwo\r\n");
    await writeFile(join(main, "kept", "run.sh"), "#!/bin/sh\n");
    await symlink("run.sh", join(main, "kept", "link"));
    await git(main, "add", "-A");
    // The daemon's git leaves the bit on disk alone (core.fileMode=false), so it is set where the checkouts read it.
    await git(main, "update-index", "--chmod=+x", "kept/run.sh");
    await git(main, "-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-qm", "base");
});

afterAll(async () => {
    await rm(base, { recursive: true, force: true });
});

const checkout = async (id: string, cone?: readonly string[]): Promise<string> => {
    const target = join(base, id);
    await addWorktree(
        main,
        target,
        `agent/${id}`,
        await git(main, "rev-parse", "HEAD"),
        false,
        { historyRoot: join(base, "history"), logger, id, repo: "app", target },
        cone,
        defaultGit,
    );
    return target;
};

const expectKept = async (target: string): Promise<void> => {
    expect((await readdir(join(target, "kept", "deep"))).length).toBe(FILES);
    expect(await readFile(join(target, "kept", "deep", "f7.txt"), "utf8")).toBe("kept 7\n".repeat(40));
    expect(await readFile(join(target, "kept", "windows.crlf"), "utf8")).toBe("one\r\ntwo\r\n");
    expect((await lstat(join(target, "kept", "run.sh"))).mode & 0o111).not.toBe(0);
    expect((await lstat(join(target, "kept", "link"))).isSymbolicLink()).toBe(true);
    expect(await git(target, "-c", "core.fileMode=true", "status", "--porcelain")).toBe("");
};

test("a checkout of many files is whole and clean", async () => {
    const target = await checkout("whole");
    await expectKept(target);
    expect((await readdir(join(target, "left", "deep"))).length).toBe(FILES);
});

test("a sparse checkout of many files holds its folders, whole and clean, and nothing else", async () => {
    const target = await checkout("sparse", ["kept"]);
    await expectKept(target);
    expect(await readdir(target)).not.toContain("left");
});
