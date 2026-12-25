import { isLandConflict, keepDeletedPrompt, landConflictPrompt } from "./land-conflict.js";
import { RESUME_NOTES, withResumeNote } from "./resume.js";

// Both prompts are one errand, which the chat folds as one, a re-run's resume note in front included; and both commit
// only what is left, since the land usually committed the worktree and `git commit` with nothing staged exits 1.
it(`is recognised however it was composed or re-run, and commits only what is left`, () => {
    const prompts = [
        keepDeletedPrompt([{ repo: `root`, path: `docs/a.md`, reason: `workspace` }], `main`),
        landConflictPrompt([{ repo: `root`, clean: 0, mainBranch: `main`, paths: [{ path: `a.ts`, reason: `diverged` }] }]),
    ];
    for (const prompt of prompts) {
        expect(isLandConflict(withResumeNote(prompt, RESUME_NOTES.restart))).toBe(true);
        expect(prompt).toContain("git diff --cached --quiet || git commit -qm wip`");
        expect(prompt).toContain("`git rebase main`");
    }
    // "Keep both sides" would bring the owner's deleted file back.
    expect(prompts[0]).toContain(`Keep them deleted: do not re-create them`);
});
