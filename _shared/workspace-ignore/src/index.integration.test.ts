import { execFileSync } from "node:child_process";
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sleep } from "@intentic/base/async";
import { createIgnoreScope } from "./index.js";

/* descend() against a real tree: a missing .gitignore adds no rules, an unreadable one is not read as missing. */

let root: string;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "workspace-ignore-"));
});
afterEach(() => {
    rmSync(root, { recursive: true, force: true });
});

test("a directory's .gitignore layers its rules, and a directory without one adds none", async () => {
    writeFileSync(join(root, ".gitignore"), "build/\n");
    mkdirSync(join(root, "plain"));
    const scope = await (await createIgnoreScope().descend(root, "")).descend(join(root, "plain"), "plain");
    expect(scope.isIgnored("build", "plain/build", true)).toBe(true);
    expect(scope.isIgnored("src", "plain/src", true)).toBe(false);
});

test("a .gitignore that cannot be read fails the descend instead of reading as no rules", async () => {
    mkdirSync(join(root, ".gitignore"));
    await expect(createIgnoreScope().descend(root, "")).rejects.toMatchObject({ code: "EISDIR" });
});

test("a named pipe called .gitignore holds no rules, and the descend does not wait on it", async () => {
    const pipe = join(root, ".gitignore");
    execFileSync("mkfifo", [pipe]);
    const descended = createIgnoreScope().descend(root, "");
    const first = await Promise.race([descended, sleep(2_000).then(() => "still waiting" as const)]);
    // Lets go of a plain open, which waits for a writer for good.
    closeSync(openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK));
    expect(first).not.toBe("still waiting");
    expect((await descended).isIgnored("src", "src", true)).toBe(false);
});
