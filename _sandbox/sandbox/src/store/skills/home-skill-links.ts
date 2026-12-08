import { readdir, readlink, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { errnoCode, undefinedIfMissing } from "@intentic/base/errors";
import { skillFolderNames } from "../../skill-file.js";
import { loadedSkillDir, loadedSkillsRoot } from "../loaded-skills.js";

/* ONE PATH FOR EVERY SKILL (2026-12-08). Every turn was told a skill's file is `/root/.claude/skills/<name>/SKILL.md`, or
   the workspace root's `.agents/skills/<name>/SKILL.md` for its own, and the skills list does not say which is which:
   in the two weeks to 2026-12-08, 19 conversations read the first path for a workspace skill, got "File does not exist",
   and only then found it. So the image's folder holds a link per workspace skill (`<home>/<name>` → the workspace's
   `.agents/skills/<name>`), and the prompt names that one folder. The target is absolute on the workspace root, which an
   isolated turn sees as its own checkout, so each turn reads its own copy; a skill its checkout lacks is a dangling link,
   which no loader lists.
   Who else reads the folder: Claude Code (user settings) finds each skill twice, here and through the project's
   `.claude/skills`, and keeps one, since it drops a skill whose file it already loaded under another path (checked
   against the Agent SDK 0.3.337, a dangling link skipped too). The daemon's own listings of the image's skills
   (skillFolderNames: Pi's `--skill` list, the catalogue note) take real folders only, so a link never counts as built in.
   OpenCode, handed both folders, keys skills by name. A built-in of a workspace skill's name keeps its folder here. */

// One pass per folder at a time: turns open concurrently, and each runs one.
const passing = keyedLock<string>();

// EEXIST is a concurrent writer getting there first.
const link = async (target: string, path: string): Promise<void> => {
    try {
        await symlink(target, path);
    } catch (failure) {
        if (errnoCode(failure) !== "EEXIST") {
            throw failure;
        }
    }
};

/**
 * Converges `home`, the image's skills folder, on a link per skill in `root`'s `.agents/skills`: one added for each
 * skill it lacks, and each of ours whose skill is gone removed. Nothing when `home` is unset or absent.
 */
export const linkSkillsIntoHome = (home: string, root: string): Promise<void> =>
    home === ""
        ? Promise.resolve()
        : passing(home, async () => {
              const entries = await readdir(home, { withFileTypes: true }).catch(undefinedIfMissing);
              if (entries === undefined) {
                  return;
              }
              const names = new Set(await skillFolderNames(loadedSkillsRoot(root)));
              const ours = `${loadedSkillsRoot(root)}/`;
              const present = new Set<string>();
              for (const entry of entries) {
                  const path = join(home, entry.name);
                  const target = entry.isSymbolicLink() ? await readlink(path).catch(undefinedIfMissing) : undefined;
                  if (target?.startsWith(ours) === true && (!names.has(entry.name) || target !== loadedSkillDir(root, entry.name))) {
                      await rm(path, { force: true });
                  } else {
                      present.add(entry.name);
                  }
              }
              for (const name of [...names].filter((candidate) => !present.has(candidate))) {
                  await link(loadedSkillDir(root, name), join(home, name));
              }
          });
