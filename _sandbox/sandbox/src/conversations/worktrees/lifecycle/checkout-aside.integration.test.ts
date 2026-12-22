import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { defaultGit, gitInit, type GitRunner } from "@intentic/base/git";
import { createLogger } from "../../../logger.js";
import { addWorktree } from "./checkout-aside.js";
import type { Sharing } from "./shared-checkout.js";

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

const checkout = async (id: string, cone?: readonly string[], sharing?: Sharing): Promise<string> => {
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
        sharing,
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

// The filesystem under a suite may share no blocks, so the clone is a plain copy here: what is pinned is which files are
// taken from the main checkout, and that git has the last word on every one.
const copied = (over: Partial<Sharing> = {}): Sharing & { readonly taken: string[] } => {
    const taken: string[] = [];
    return {
        taken,
        can: async () => true,
        clone: async (from, to) => {
            taken.push(relative(main, from));
            await copyFile(from, to);
        },
        ...over,
    };
};

test("where files can share blocks, the main checkout's are taken and the checkout is whole and clean", async () => {
    const sharing = copied();
    const target = await checkout("shared", undefined, sharing);
    await expectKept(target);
    expect((await readdir(join(target, "left", "deep"))).length).toBe(FILES);
    // Every plain file, and not the link.
    expect(sharing.taken).toHaveLength(FILES * 2 + 3);
    expect(sharing.taken).not.toContain("kept/link");
});

test("an edit in the main checkout, a file deleted there and one the branch has otherwise all come out as committed", async () => {
    const committed = await readFile(join(main, "kept/deep/f1.txt"), "utf8");
    await writeFile(join(main, "kept/deep/f1.txt"), "edited here, not committed\n");
    await rm(join(main, "kept/deep/f2.txt"));
    try {
        const target = await checkout("edited", undefined, copied());
        expect(await readFile(join(target, "kept/deep/f1.txt"), "utf8")).toBe(committed);
        await expectKept(target);
    } finally {
        await git(main, "checkout", "--", "kept/deep");
    }
});

test("a filesystem that refuses every clone costs a few tries, and git writes the files", async () => {
    let tries = 0;
    const refusing: Sharing = {
        can: async () => true,
        clone: async () => {
            tries += 1;
            throw new Error("EOPNOTSUPP");
        },
    };
    await expectKept(await checkout("refused", undefined, refusing));
    expect(tries).toBeLessThan(60);
});

test("a checkout that cannot be written leaves nothing behind, as git's own does", async () => {
    const failing: GitRunner = (dir, args, ...rest) => (args.includes("checkout-index") ? Promise.reject(new Error("No space left on device")) : defaultGit(dir, args, ...rest));
    const target = join(base, "full");
    const adding = addWorktree(
        main,
        target,
        "agent/full",
        await git(main, "rev-parse", "HEAD"),
        false,
        { historyRoot: join(base, "history"), logger, id: "full", repo: "app", target },
        undefined,
        failing,
        copied(),
    );
    await expect(adding).rejects.toThrow("No space left");
    expect(await pathExists(target)).toBe(false);
    expect(await git(main, "worktree", "list")).not.toContain(target);
});

test("a sparse checkout of many files holds its folders, whole and clean, and nothing else", async () => {
    const target = await checkout("sparse", ["kept"]);
    await expectKept(target);
    expect(await readdir(target)).not.toContain("left");
});
