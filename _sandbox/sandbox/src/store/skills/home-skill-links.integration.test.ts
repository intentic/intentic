import { mkdtempSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillFolderNames } from "../../skill-file.js";
import { loadedSkillDir } from "../loaded-skills.js";
import { linkSkillsIntoHome } from "./home-skill-links.js";

// A workspace root with `skills` under `.agents/skills`, and an image folder holding `baked`, as real folders.
const layout = async (skills: readonly string[], baked: readonly string[]): Promise<{ root: string; home: string }> => {
    const base = mkdtempSync(join(tmpdir(), "home-skill-links-"));
    const root = join(base, "work");
    const home = join(base, "home", ".claude", "skills");
    for (const name of skills) {
        await mkdir(loadedSkillDir(root, name), { recursive: true });
        await writeFile(join(loadedSkillDir(root, name), "SKILL.md"), `workspace ${name}\n`);
    }
    for (const name of baked) {
        await mkdir(join(home, name), { recursive: true });
        await writeFile(join(home, name, "SKILL.md"), `built in ${name}\n`);
    }
    await mkdir(home, { recursive: true });
    return { root, home };
};

test("every workspace skill reads at the image's folder, a built-in of its name keeps its own, and no listing counts a link as built in", async () => {
    const { root, home } = await layout(["omen", "intentic"], ["intentic", "fleet"]);
    await linkSkillsIntoHome(home, root);

    expect(await readlink(join(home, "omen"))).toBe(loadedSkillDir(root, "omen"));
    expect(await readFile(join(home, "omen", "SKILL.md"), "utf8")).toBe("workspace omen\n");
    expect(await readFile(join(home, "intentic", "SKILL.md"), "utf8")).toBe("built in intentic\n");
    expect(await skillFolderNames(home)).toEqual(["fleet", "intentic"]);
});

test("a link whose skill is gone goes, one that is not ours stays, and a pass with nothing to do changes nothing", async () => {
    const { root, home } = await layout(["omen", "rog"], ["fleet"]);
    await linkSkillsIntoHome(home, root);
    await rm(loadedSkillDir(root, "rog"), { recursive: true });
    await symlink("/elsewhere/mine", join(home, "mine"));

    await linkSkillsIntoHome(home, root);
    await linkSkillsIntoHome(home, root);

    expect((await readdir(home)).toSorted()).toEqual(["fleet", "mine", "omen"]);
    expect(await readlink(join(home, "mine"))).toBe("/elsewhere/mine");
});

test("an unset or absent image folder is left alone", async () => {
    const { root, home } = await layout(["omen"], []);
    await rm(home, { recursive: true });
    await linkSkillsIntoHome("", root);
    await linkSkillsIntoHome(home, root);

    await expect(lstat(home)).rejects.toThrow();
});
