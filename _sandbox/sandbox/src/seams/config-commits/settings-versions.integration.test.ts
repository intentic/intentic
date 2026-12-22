import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { commitOnly } from "../../git/changes/changes-index.js";
import { versionedRepoWrite } from "./settings-versions.js";

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) {
        rmSync(root, { recursive: true, force: true });
    }
});

const git = (root: string, ...args: string[]): string => execFileSync("git", args, { cwd: root, encoding: "utf8" });

// An AGENTS.md rule the owner approved goes into the repository the file belongs to: committed there on its own, unless
// the file already held their own unsaved edits (needs/kinds/instruction-need.ts).
test("a write in a nested repository is committed there, and one into a file the owner was editing is not", async () => {
    const game = mkdtempSync(join(tmpdir(), "settings-versions-"));
    roots.push(game);
    git(game, "init", "-q");
    writeFileSync(join(game, "AGENTS.md"), "- one\n");
    git(game, "add", "-A");
    git(game, "-c", "user.name=owner", "-c", "user.email=owner@example.com", "commit", "-q", "-m", "Initialize game");
    const locked: string[] = [];
    const host = unstubbed<Pick<Services, "agentWorktrees" | "git" | "logger">>("services", {
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", {
            mainDir: (repo) => (repo === "game" ? game : ""),
            withRepoLock: async (repo, run) => {
                locked.push(repo);
                return run();
            },
        }),
        git: unstubbed<Services["git"]>("git", { commitOnly }),
    });

    const kept = await versionedRepoWrite(host, "game", "AGENTS.md", "Instructions: remember in game/AGENTS.md: two", async () =>
        writeFileSync(join(game, "AGENTS.md"), "- one\n- two\n"),
    );
    expect(kept).toBe(true);
    // Under that repo's lock, so a land touching the same file queues behind it rather than racing it.
    expect(locked).toEqual(["game"]);
    expect(git(game, "log", "-1", "--format=%s", "--name-only").trim().split("\n")).toEqual(["Instructions: remember in game/AGENTS.md: two", "", "AGENTS.md"]);

    writeFileSync(join(game, "AGENTS.md"), "- one\n- two\n- the owner's own, unsaved\n");
    const theirs = await versionedRepoWrite(host, "game", "AGENTS.md", "Instructions: three", async () =>
        writeFileSync(join(game, "AGENTS.md"), "- one\n- two\n- the owner's own, unsaved\n- three\n"),
    );
    expect(theirs).toBe(false);
    expect(git(game, "status", "--porcelain").trim()).toBe("M AGENTS.md");
});
