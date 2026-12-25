import { mkdtempSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { SKILL_FILE } from "../skill-file.js";
import { LEGACY_ACCOUNT_SKILL_MARKER, loadedSkillDir, loadedSkillFile, stampSkill, type SkillWriter } from "../store/loaded-skills.js";
import { readWorkspaceFile, removeWorkspacePath, writeWorkspaceFile } from "../workspace/files/workspace-files.js";
import { retireSkills } from "./skill-retirement.js";

// The pass runs against real folders: what it must never do is delete, so the tests read what is left on disk and what
// landed in the history trash.

// The frontmatter the drafts skill shipped with before the queue became approvals (2026-09-02).
const SHIPPED_DRAFTS = `---
name: drafts
description: Create post drafts for owner approval by writing JSON files into .intentic/config/drafts/. Use whenever asked to prepare, draft, propose, or schedule posts (X, Reddit, YouTube, Discord, …) instead of posting immediately.
---

# Drafts
`;

const skill = (name: string): string => `---\nname: ${name}\ndescription: Use for ${name}.\n---\n\nBody.\n`;

const setup = () => {
    const root = mkdtempSync(join(tmpdir(), "skill-retire-"));
    const history = mkdtempSync(join(tmpdir(), "skill-retire-history-"));
    const services = {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        files: unstubbed<Services["files"]>("files", { read: readWorkspaceFile, write: writeWorkspaceFile, remove: removeWorkspacePath }),
    };
    return { root, history, services };
};

const place = async (root: string, name: string, text: string, writer: SkillWriter = "owner"): Promise<void> => {
    await mkdir(loadedSkillDir(root, name), { recursive: true });
    await writeFile(loadedSkillFile(root, name), stampSkill(text, writer));
};

const present = async (root: string, name: string): Promise<boolean> =>
    stat(loadedSkillFile(root, name)).then(
        () => true,
        () => false,
    );

const trashNames = async (history: string): Promise<string[]> => (await readdir(join(history, "trash")).catch(() => [])).toSorted();

test("a stamped skill no current writer claims, and the drafts skill intentic shipped, go to the history trash, never erased", async () => {
    const { root, history, services } = setup();
    // A baked tool a later release dropped from its registry, and a static writer's name it no longer writes.
    await place(root, "old-tool", skill("old-tool"), "baked-tool");
    await place(root, "old-approvals", skill("old-approvals"), "approvals");
    await place(root, "drafts", SHIPPED_DRAFTS);

    const pass = await retireSkills(services, history, () => 1_760_000_000_000);

    expect(pass.trashed.map((entry) => entry.name)).toEqual(["drafts", "old-approvals", "old-tool"]);
    expect(pass.skipped).toEqual([]);
    expect(await present(root, "old-tool")).toBe(false);
    expect(await trashNames(history)).toEqual(["skill-drafts-1760000000000", "skill-old-approvals-1760000000000", "skill-old-tool-1760000000000"]);
    expect(await readFile(join(history, "trash", "skill-drafts-1760000000000", SKILL_FILE), "utf8")).toBe(SHIPPED_DRAFTS);
});

const UNKNOWN_STAMP = "<!-- intentic:skill-writer=future-writer · written by the sandbox; edits here are overwritten -->";

test("what a writer still claims, what the owner wrote, and any doubt about whose it is, stays", async () => {
    const { root, history, services } = setup();
    const claimed: [string, SkillWriter][] = [["approvals", "approvals"], ["lsp", "baked-tool"], ["ssh", "ssh"], ["github", "cli"], ["omen", "peer"], ["reddit", "account"], ["tailscale", "tunnel"]];
    for (const [name, writer] of claimed) {
        await place(root, name, skill(name), writer);
    }
    // Unstamped is the owner's, whatever its name.
    await place(root, "old-tool", skill("old-tool"));
    await place(root, "drafts", "---\nname: drafts\ndescription: My blog drafts live in ~/blog; use when I say draft.\n---\n\nMine.\n");
    // What a newer release's writer leaves behind, seen after a rollback, and the stamp account skills carried first.
    await place(root, "future", skill("future").replace("---\n\n", `---\n\n${UNKNOWN_STAMP}\n\n`));
    await place(root, "x", skill("x").replace("---\n\n", `---\n\n${LEGACY_ACCOUNT_SKILL_MARKER}\n\n`));

    expect(await retireSkills(services, history)).toEqual({ trashed: [], kept: claimed.length + 4, skipped: [] });
    expect(await trashNames(history)).toEqual([]);
});

test("a skill folder whose file does not read is skipped and reported, never removed", async () => {
    const { root, history, services } = setup();
    await mkdir(loadedSkillDir(root, "half-written"), { recursive: true });

    const pass = await retireSkills(services, history);

    expect(pass).toEqual({ trashed: [], kept: 0, skipped: [{ name: "half-written", why: "SKILL.md missing or unreadable" }] });
    expect((await stat(loadedSkillDir(root, "half-written"))).isDirectory()).toBe(true);
});

test("a loaded folder that cannot be listed fails the pass whole instead of reading as empty", async () => {
    const { root, history, services } = setup();
    await place(root, "old-tool", skill("old-tool"), "baked-tool");
    const skills = join(root, ".agents", "skills");
    await rm(skills, { recursive: true, force: true });
    // A link to itself: listing it fails with ELOOP, not ENOENT, whoever runs the test.
    await symlink(skills, skills);

    await expect(retireSkills(services, history)).rejects.toMatchObject({ code: "ELOOP" });
    expect(await trashNames(history)).toEqual([]);
});
