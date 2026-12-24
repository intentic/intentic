import { lstat, mkdir, mkdtemp, readFile, readlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkClaudeState } from "./session-store.js";
const scratch = async (): Promise<{ home: string; work: string }> => {
    const root = await mkdtemp(join(tmpdir(), "session-store-"));
    return { home: join(root, "home"), work: join(root, "work") };
};

test("links every conversation-owned ~/.claude store to the workspace, creating both ends", async () => {
    const { home, work } = await scratch();
    await linkClaudeState(work, home);
    for (const name of ["projects", "plans", "backups", "tasks", "sessions", "session-env", "shell-snapshots", "todos"]) {
        expect(await readlink(join(home, ".claude", name))).toBe(join(work, ".intentic", "records", "sessions", "claude", name));
        expect((await lstat(join(work, ".intentic", "records", "sessions", "claude", name))).isDirectory()).toBe(true);
    }
});

test("a real directory (a dev-host run) throws, is left intact, and does not block the other links", async () => {
    const { home, work } = await scratch();
    const projects = join(home, ".claude", "projects");
    await mkdir(projects, { recursive: true });
    await writeFile(join(projects, "real.jsonl"), "{}");
    await expect(linkClaudeState(work, home)).rejects.toThrow("not symlinks");
    expect((await lstat(projects)).isSymbolicLink()).toBe(false);
    expect((await lstat(join(projects, "real.jsonl"))).isFile()).toBe(true);
    // The refusal is per entry: every other store still converged onto the workspace.
    expect(await readlink(join(home, ".claude", "plans"))).toBe(join(work, ".intentic", "records", "sessions", "claude", "plans"));
    // A store we did not take over is someone else's ~/.claude: its retention is not ours to rewrite.
    await expect(readFile(join(home, ".claude", "settings.json"), "utf8")).rejects.toThrow("ENOENT");
});

const settingsOf = async (home: string): Promise<Record<string, unknown>> =>
    JSON.parse(await readFile(join(home, ".claude", "settings.json"), "utf8"));

// Without this the 30-day default sweep is the one thing left that deletes a persisted transcript. Long, not zero: the
// CLI rejects 0 outright, so a "never" written that way would fail the whole settings load.
test("holds the transcript sweep off with a long retention window, keeping what the settings already say", async () => {
    const { home, work } = await scratch();
    await linkClaudeState(work, home);
    expect(await settingsOf(home)).toEqual({ cleanupPeriodDays: 3650 });
    await writeFile(join(home, ".claude", "settings.json"), JSON.stringify({ model: "opus", cleanupPeriodDays: 30 }));
    // A second run is a daemon restarted in the same container.
    await linkClaudeState(work, home);
    expect(await settingsOf(home)).toEqual({ model: "opus", cleanupPeriodDays: 3650 });
});
