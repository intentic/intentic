import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CLOSURE_FILE, closureUnchanged, recordClosure } from "./freeze-closure.js";

// A freeze skipped here is one that never loads a document module, so everything it would have read has to be in the
// digest: a module's bytes, the installed versions, a release a shape could be dated by. A miss would leave a stored
// shape unrecorded, which no later check knows to look for.

const dirs: string[] = [];
afterEach(async () => {
    for (const dir of dirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

const setup = async (): Promise<{ repo: string; pkg: string; write: (path: string, text: string) => Promise<void> }> => {
    const repo = await mkdtemp(join(tmpdir(), "intentic-freeze-closure-"));
    dirs.push(repo);
    const write = async (path: string, text: string): Promise<void> => {
        await mkdir(dirname(join(repo, path)), { recursive: true });
        await writeFile(join(repo, path), text);
    };
    await write("pkg/src/a.ts", "export const a = 1;\n");
    await write("pkg/src/unread.ts", "export const unread = 1;\n");
    await write("node_modules/.pnpm/lock.yaml", "zod: 4\n");
    const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { stdio: "ignore" });
    git("init", "-q");
    git("add", "pkg");
    git("commit", "-q", "-m", "base");
    return { repo, pkg: join(repo, "pkg"), write };
};

const LOADED = (repo: string): string[] => [join(repo, "pkg/src/a.ts"), join(repo, "node_modules/zod/index.js"), "/elsewhere/b.ts"];

test("a freeze is known to write nothing while every file it loaded reads the same, whatever else moved", async () => {
    const { repo, pkg, write } = await setup();
    expect(closureUnchanged(repo, pkg)).toBe(false);
    recordClosure(repo, pkg, LOADED(repo));
    expect(closureUnchanged(repo, pkg)).toBe(true);
    await write("pkg/src/unread.ts", "export const unread = 2;\n");
    expect(closureUnchanged(repo, pkg)).toBe(true);
    await write("pkg/src/a.ts", "export const a = 2;\n");
    expect(closureUnchanged(repo, pkg)).toBe(false);
    // Put back, it is the same tree again.
    await write("pkg/src/a.ts", "export const a = 1;\n");
    expect(closureUnchanged(repo, pkg)).toBe(true);
    await rm(join(repo, "pkg/src/a.ts"));
    expect(closureUnchanged(repo, pkg)).toBe(false);
});

test("an install of other versions and a new release each ask for the freeze again", async () => {
    const { repo, pkg, write } = await setup();
    recordClosure(repo, pkg, LOADED(repo));
    await write("node_modules/.pnpm/lock.yaml", "zod: 5\n");
    expect(closureUnchanged(repo, pkg)).toBe(false);
    recordClosure(repo, pkg, LOADED(repo));
    expect(closureUnchanged(repo, pkg)).toBe(true);
    execFileSync("git", ["-C", repo, "tag", "v1.0.0"]);
    expect(closureUnchanged(repo, pkg)).toBe(false);
});

test("a freeze that certified nothing forgets the last one that did", async () => {
    const { repo, pkg } = await setup();
    recordClosure(repo, pkg, LOADED(repo));
    recordClosure(repo, pkg, undefined);
    expect(existsSync(join(pkg, CLOSURE_FILE))).toBe(false);
    expect(closureUnchanged(repo, pkg)).toBe(false);
});
