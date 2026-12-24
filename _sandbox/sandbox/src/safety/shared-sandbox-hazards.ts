import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import { BUILTIN_SKILLS_ROOT } from "../store/loaded-skills.js";

// The hazards safety/shared-sandbox-refusals.ts looks for, and what the agent whose command holds one is told: why it was
// refused, and what does the same without the harm.

export const WORKTREES = `${HISTORY_ROOT}/worktrees`;

// Down to this depth a walk lists names rather than reading a tree: `find / -maxdepth 2` reaches /history/worktrees
// but not into any checkout under it.
export const BOUNDED_DEPTH = 2;

export type WalkedRoot = "filesystem" | "history" | "home";

export type SharedHazard =
    // `path` as the command spelled it (`.` when the program walks its working directory by default); `resolved` is
    // where it points.
    | { readonly kind: "walk"; readonly program: string; readonly path: string; readonly resolved: string; readonly root: WalkedRoot }
    // `command` is the stash invocation as it reads (`git stash`, `git stash pop`); `action` what it does (`push` for
    // a bare `git stash` or one with only options).
    | { readonly kind: "stash"; readonly command: string; readonly action: string }
    // `path` as the command spelled it.
    | { readonly kind: "kill"; readonly path: string }
    // Only where the search was asked to look for one (HazardScope.push).
    | { readonly kind: "push" };

const WALKED = {
    filesystem: () => "the whole filesystem",
    history: (resolved) => `\`${resolved}\``,
    home: () => "the home directory",
} satisfies Record<WalkedRoot, (resolved: string) => string>;

const WHY = {
    filesystem: `\`${WORKTREES}\` holds every conversation's checkout, tens of gigabytes, and one such walk read 3.2 GB in two minutes and stalled every session on the machine.`,
    history: `\`${WORKTREES}\` holds every conversation's checkout, tens of gigabytes, and one such walk read 3.2 GB in two minutes and stalled every session on the machine.`,
    home: "The home directory holds gigabytes of toolchain caches and package stores, and a walk of it slows every session on the machine.",
} satisfies Record<WalkedRoot, string>;

/** What a refused walk is told: why, and where to look instead. */
export const walkRefusal = (hazard: Extract<SharedHazard, { kind: "walk" }>): string =>
    [
        `Refused: \`${hazard.program} ${hazard.path}\` walks ${WALKED[hazard.root](hazard.resolved)}.`,
        WHY[hazard.root],
        `Look somewhere bounded instead: \`rg --files ${WORKSPACE_ROOT} | rg <name>\` for a file in this workspace;`,
        `every skill's file is \`${BUILTIN_SKILLS_ROOT}/<name>/SKILL.md\`, this workspace's own included;`,
        `another conversation's work is \`agents find '<text>'\` and \`agents show <handle>\`.`,
        `A shallow look (\`ls /\`, \`find / -maxdepth ${BOUNDED_DEPTH}\`) and a walk under a named folder (${WORKSPACE_ROOT}, /tmp, /usr) are fine.`,
    ].join(" ");

/** What a refused stash is told: why, and the patch to save instead. */
export const stashRefusal = (hazard: Extract<SharedHazard, { kind: "stash" }>): string =>
    [
        `Refused: \`${hazard.command}\` changes the stash, and every conversation's checkout of a repository shares that one stash (\`refs/stash\` in the common git dir):`,
        "a push lands on top of other conversations' entries, a pop or apply can bring back another conversation's work, and a drop or clear deletes it.",
        "Save a patch instead: `git diff HEAD > /tmp/<name>.patch` (staged changes included), and `git apply /tmp/<name>.patch` to bring it back.",
        "To run something on the commit your work started from, `base run <command>` does it beside your tree without touching it.",
        "`git stash list` and `git stash show` are fine.",
    ].join(" ");

/** What a refused kill is told: why, and what to name instead. */
const killRefusal = (hazard: Extract<SharedHazard, { kind: "kill" }>): string =>
    [
        `Refused: \`fuser -k ${hazard.path}\` kills every process that has \`${hazard.path}\` open or stands in it, which is nearly all of them here:`,
        "the sandbox itself and every other conversation's work.",
        "Name what you mean to end: `fuser -k <port>/tcp`, or `kill <pid>` for a process you started.",
    ].join(" ");

/** What a refused push is told: why, and where the backup stands instead. The git shim says the same in its own words. */
export const HANDS_OFF_PUSH_REFUSAL = [
    "Refused: `git push` from your own checkout. This sandbox runs hands-off and backs up by itself when your turn ends;",
    "pushing from your branch would put work on the remote before it is accepted.",
    "Do not look for another way to push; it happens as your turn ends.",
    "`backup status` shows where things stand.",
    "For a repository outside the workspace, name its folder in the command: `git -C /tmp/<clone> push`.",
].join(" ");

/** What a refused command is told, whichever hazard it was. */
export const refusalOf = (hazard: SharedHazard): string => {
    switch (hazard.kind) {
        case "walk":
            return walkRefusal(hazard);
        case "stash":
            return stashRefusal(hazard);
        case "kill":
            return killRefusal(hazard);
        case "push":
            return HANDS_OFF_PUSH_REFUSAL;
    }
};
