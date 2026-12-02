import type { TurnErrand } from "../schemas/speaker.js";

// WHAT THE PIPELINES EXTENSION SAYS TO A FIX AGENT, as a reader recognises it: the brief a fix attempt opens on, the
// nudge a continued attempt gets, and each later failure on main said to main's one fix agent. Those turns carry their
// errand (`ci-fix`, `ci-fix-nudge`); the rows recorded before the extension sent it (until 2026-12-02) are read by their
// openings here, so a reader draws them as the sandbox's words rather than the owner's bubble. The openings are
// composed in `_extensions/pipelines` (ci-fix.ts, main-fixer.ts), whose tests hold every one of them to this reader:
// keep each byte-identical across releases.

const FOLLOW_UP = "More of main's CI failed: ";
const PREFACE = "Main's CI is failing: ";
const BRIEF = 'The CI pipeline for the workspace repo "';
const NUDGE = /^The CI failure on "[^"]+" .*? is still open, and this conversation is the attempt at it\./u;

/** Which CI errand a prompt is, read by its opening; undefined for anything else. */
export const ciFixErrandOf = (prompt: string): TurnErrand | undefined => {
    if (prompt.startsWith(FOLLOW_UP) || NUDGE.test(prompt)) {
        return "ci-fix-nudge";
    }
    return prompt.startsWith(PREFACE) || prompt.startsWith(BRIEF) ? "ci-fix" : undefined;
};

/** What a CI prompt says failed, where it says: the jobs by name, and whether it is a later failure on main told to the
 *  fix agent already on it. */
export interface CiFailureNamed {
    readonly jobs: readonly string[];
    readonly again: boolean;
}

// `run 41 failed 2 jobs: "verify-core", "lint", on main of "web".`: the jobs are quoted, one comma between each.
const RUN_JOBS = /^(?:More of main's CI failed|Main's CI is failing): run \d+ failed \d+ jobs?: ((?:"[^"]*"(?:, )?)+), on /u;
const QUOTED = /"([^"]*)"/gu;
// The brief's own line, `Failed jobs: verify-core, lint.`, a paragraph of its own.
const BRIEF_JOBS = /^Failed jobs: (.+)\.$/mu;

export const ciFailureNamed = (prompt: string): CiFailureNamed | undefined => {
    const run = RUN_JOBS.exec(prompt);
    if (run !== null) {
        return { jobs: [...run[1]!.matchAll(QUOTED)].map((match) => match[1]!), again: prompt.startsWith(FOLLOW_UP) };
    }
    const listed = ciFixErrandOf(prompt) === undefined ? null : BRIEF_JOBS.exec(prompt);
    return listed === null ? undefined : { jobs: listed[1]!.split(", "), again: false };
};
