import { ciFailureNamed, ciFixErrandOf } from "./ci-fix-prompts.js";
import { errandOfPrompt } from "../events/errands.js";

// The words main's fix agent was sent before its turns named their errand, as a record of 2026-12-01 holds them: drawn as
// the owner's own bubble until a reader recognised them.
const FOLLOW_UP = `More of main's CI failed: run 46758128754 failed 2 jobs: "verify-core / verify", "verify-platform / verify", on main of "intentic". It is a later run, at commit 176fb5c. The run is still going, so these are the jobs that have failed in it so far.\n\n--- what failed ---\n2 failed jobs:`;
const PREFACED = `Main's CI is failing: run 41 failed 1 job: "verify-core", on main of "web". The run has finished.\n\nThe CI pipeline for the workspace repo "web" failed on branch main (https://github.com/acme/web/actions/runs/41). Investigate and fix it.\n\nFailed jobs: verify-core.`;
const BRIEF = `The CI pipeline for the workspace repo "web" failed on branch main (https://github.com/acme/web/actions/runs/41). Investigate and fix it.\n\nFailed jobs: unit, typecheck.\n\nWhat failed is below.`;
const NUDGE = `The CI failure on "web" on branch main (https://github.com/acme/web/actions/runs/41) is still open, and this conversation is the attempt at it. Your earlier turn ended without landing a fix.\n\nFailed jobs: unit.`;

describe(`a CI fix's prompt read by its opening`, () => {
    test(`is the brief, or a later word on the same failure`, () => {
        expect(ciFixErrandOf(FOLLOW_UP)).toBe(`ci-fix-nudge`);
        expect(ciFixErrandOf(NUDGE)).toBe(`ci-fix-nudge`);
        expect(ciFixErrandOf(PREFACED)).toBe(`ci-fix`);
        expect(ciFixErrandOf(BRIEF)).toBe(`ci-fix`);
        expect(errandOfPrompt(FOLLOW_UP)).toBe(`ci-fix-nudge`);
        expect(ciFixErrandOf(`Why did main's CI fail?`)).toBeUndefined();
    });

    test(`names the jobs it says failed, and whether it is a later failure`, () => {
        expect(ciFailureNamed(FOLLOW_UP)).toEqual({ jobs: [`verify-core / verify`, `verify-platform / verify`], again: true });
        expect(ciFailureNamed(PREFACED)).toEqual({ jobs: [`verify-core`], again: false });
        expect(ciFailureNamed(BRIEF)).toEqual({ jobs: [`unit`, `typecheck`], again: false });
        expect(ciFailureNamed(`Failed jobs: unit.`)).toBeUndefined();
    });
});
