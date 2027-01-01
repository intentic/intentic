import { SandboxTroubleSchema, UNCODED, USAGE_OTHER, USAGE_PROVIDERS, USAGE_RUNTIMES } from "@intentic/api-contract/ingress";
import { capabilitiesOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { failureWhoseOf } from "@intentic/sandbox-contract/policy/failure-codes";
import { failureWords } from "@intentic/sandbox-contract/policy/failure-words";
import { spokenByPerson } from "@intentic/sandbox-contract/schemas/speaker";
import { memoryCaused } from "../agent/run/turn/recovery/restart-resume-policy.js";
import { opt } from "../opt.js";
import type { DomainEventMap } from "../seams/domain-events.js";
import type { PreviousRun } from "../system/boot/restarts/restart-record.js";
import { version } from "../version.js";
import type { Problem } from "./problem-journal.js";

// What of a thing that went wrong here is a problem for the platform to hear of, in the words a report may carry.

const named = (set: readonly string[], value: string): string => (set.includes(value) ? value : USAGE_OTHER);

// A failure with no code is told by its words, with everything that may be somebody's starred out. So is one whose code is
// no name (a runtime's own, with a space or a dot in it), which the platform would refuse together with all sent beside it.
const coded = (code: string | undefined, said: string): Pick<Problem, "code" | "words"> =>
    code !== undefined && SandboxTroubleSchema.shape.code.safeParse(code).success ? { code } : { code: UNCODED, ...opt("words", failureWords(said)) };

/**
 * A run's failure: a person's whatever it is, anybody else's (an automation, a subagent) only when it is ours, since its
 * own side of it is no person waiting for an answer. Undefined for a run that did not fail, and for one the sandbox sends
 * again by itself, whose next ending says what became of it.
 */
export const problemOfRun = ({ failure, code, rerun, speaker, ranOn }: DomainEventMap["run.settled"]): Problem | undefined => {
    if (failure === undefined || rerun !== undefined || (!spokenByPerson(speaker) && failureWhoseOf(code) !== "ours")) {
        return undefined;
    }
    return {
        kind: "turn",
        ...coded(code, failure),
        version,
        ...(ranOn === undefined
            ? {}
            : { provider: named(USAGE_PROVIDERS, ranOn.provider), runtime: named(USAGE_RUNTIMES, capabilitiesOf(ranOn.provider, ranOn.harness).runtime) }),
    };
};

/** Whether a run says its person got past whatever stood before it. */
export const gotPast = ({ failure, stopped, speaker }: DomainEventMap["run.settled"]): boolean => failure === undefined && stopped !== true && spokenByPerson(speaker);

export const problemOfLand = ({ code, reason }: DomainEventMap["land.broke"]): Problem => ({ kind: "land", ...coded(code, reason), version });

/**
 * The daemon that ran before this one dying: of itself, for want of memory, or ended by netd because it stopped answering.
 * Undefined for one that was stopped, and for a kill nothing on file explains, which is most often the computer going off.
 */
export const problemOfEnd = (previous: PreviousRun | undefined): Problem | undefined => {
    if (previous === undefined) {
        return undefined;
    }
    const { ended, postMortem, fatalError } = previous;
    const died = { kind: "crash", version: previous.version ?? version };
    if (ended === "oom-victim" || (postMortem !== undefined && memoryCaused(postMortem))) {
        return { ...died, code: "memory" };
    }
    if (ended === "netd-stuck") {
        return { ...died, code: "stuck" };
    }
    return ended === "crashed" ? { ...died, ...coded(fatalError === undefined ? "crashed" : undefined, fatalError ?? "") } : undefined;
};
