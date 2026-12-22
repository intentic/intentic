import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { STATE_DIR } from "@intentic/constants";
import { ignoreLocalState } from "./local-state-ignore.js";

const run = promisify(execFile);

// The flags Cursor's SDK (1.6.1) opens a turn with, for one of its rule globs, and `--no-ignore-exclude` for what its own
// ripgrep does unasked: 14.1.1 finds no `info/exclude` from a linked worktree, where the one installed here may.
const ruleScan = async (cwd: string): Promise<readonly string[]> => {
    const args = ["--files", "--hidden", "--no-require-git", "--no-ignore-exclude", "--no-config", "--follow", "--iglob", "*/**/.claude/**"];
    const { stdout } = await run("rg", args, { cwd });
    return stdout.split("\n").filter((line) => line !== "");
};

// A conversation's checkout: a linked worktree of a repo whose exclude hides `.intentic`, holding a Wine prefix whose Z:
// drive leads out of the workspace.
const checkoutWithWinePrefix = async (): Promise<string> => {
    const base = await mkdtemp(join(tmpdir(), "local-ignore-"));
    const [main, checkout, outside] = [join(base, "main"), join(base, "checkout"), join(base, "outside")];
    const git = (...args: string[]) => run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
    await git("init", "-q", main);
    await git("-C", main, "commit", "-q", "--allow-empty", "-m", "start");
    await git("-C", main, "worktree", "add", "-q", checkout);
    await writeFile(join(main, ".git/info/exclude"), `/${STATE_DIR}/*\n`);
    await mkdir(join(outside, "other/.claude"), { recursive: true });
    await writeFile(join(outside, "other/.claude/rule.md"), "someone else's");
    await mkdir(join(checkout, "app/.claude"), { recursive: true });
    await writeFile(join(checkout, "app/.claude/rule.md"), "the project's");
    const drives = join(checkout, STATE_DIR, "local/windows-apps/prefixes/app/dosdevices");
    await mkdir(drives, { recursive: true });
    await symlink(outside, join(drives, "z:"));
    return checkout;
};

test("a rule scan from a conversation's checkout stays inside the workspace", async () => {
    const checkout = await checkoutWithWinePrefix();
    expect(await ruleScan(checkout)).toHaveLength(2);

    await ignoreLocalState(checkout);

    expect(await ruleScan(checkout)).toEqual(["app/.claude/rule.md"]);
});

test("makes the folder when it is missing, and leaves a file the owner changed as it is", async () => {
    const root = await mkdtemp(join(tmpdir(), "local-ignore-"));
    const file = join(root, STATE_DIR, "local/.gitignore");
    await ignoreLocalState(root);
    expect((await readFile(file, "utf8")).split("\n")).toContain("*");

    await writeFile(file, "/cache/\n");
    await ignoreLocalState(root);

    expect(await readFile(file, "utf8")).toBe("/cache/\n");
});
