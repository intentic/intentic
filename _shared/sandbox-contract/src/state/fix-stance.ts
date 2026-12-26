import { turnedAwayCode } from "../policy/failure-codes.js";
import type { AgentSummary } from "../schemas/agents.js";
import { awaitsWake } from "../schemas/agent-next.js";

/* WHAT BECAME OF THE AGENT A SURFACE SENT AFTER A FAILURE — a failed pipeline row, a refused push. */

export type FixStanceKind =
    // A turn is in flight. Nothing is owed by the reader.
    | "working"
    // Parked on the user: a question, a plan, a permission, a setup, a conflict.
    | "needs-you"
    // The fix is written and held on the agent's branch, waiting to be reviewed and landed.
    | "ready"
    // It is in the workspace, not yet in a commit any check has run. What is left is proving it: commit and push.
    | "landed"
    // Stopped on a spent allowance, which is a wait rather than a failure and must not be drawn as one.
    | "waiting"
    // Over, with nothing held: it failed, it was interrupted, it was stopped, or it changed nothing.
    | "ended";

// WHICH words a stance says, for a reader whose language is not this file's: `label` and `hint` below are English, for
// agents and for an app that does not know the code yet, and the kit's `fixStanceWords` says the same by this code.
export type FixStanceSaid =
    | "approval"
    | "setup"
    | "question"
    | "permission"
    | "conflict"
    | "needsYou"
    | "working"
    | "ready"
    | "landed"
    | "waiting"
    | "scheduled"
    | "turnedAway"
    | "failed"
    | "interrupted"
    | "stopped"
    | "unchanged"
    | "over";

export interface FixStance {
    readonly kind: FixStanceKind;
    readonly said: FixStanceSaid;
    // True while this agent is still the failure's live answer; false once ended or landed.
    readonly ongoing: boolean;
    // True only for an ended fix: the one state where continuing it is a press rather than a chip.
    readonly retry: boolean;
    readonly label: string;
    // Why the chip says what it says, and what pressing it does; no time-relative words.
    readonly hint: string;
    // What an ending's hint holds that no code can say: the provider's own sentence, and the files left on the branch.
    readonly failure?: string | undefined;
    readonly files?: number | undefined;
}

const needsYou = (said: FixStanceSaid, label: string, hint: string): FixStance => ({ kind: "needs-you", said, ongoing: true, retry: false, label, hint });

// Ranks parked flags like the fleet does: setup outranks a plain question since it blocks the agent outright.
const ATTENTION: readonly { readonly flag: keyof AgentSummary["attention"]; readonly said: FixStanceSaid; readonly label: string; readonly why: string }[] = [
    { flag: "plan", said: "approval", label: "Approval needed", why: "it has proposed a plan and is waiting for a yes" },
    { flag: "capability", said: "setup", label: "Setup needed", why: "it needs something connected that is not connected yet" },
    { flag: "question", said: "question", label: "Question for you", why: "it has asked you something" },
    { flag: "permission", said: "permission", label: "Permission needed", why: "it wants to use a tool it needs permission for" },
    { flag: "conflict", said: "conflict", label: "Land conflict", why: "its work cannot be merged until somebody resolves a clash" },
];

// Live turn: running, unwinding a Stop, or waiting on a daemon repair; `awaiting` is handled above.
const IN_FLIGHT: ReadonlySet<AgentSummary["status"]> = new Set(["running", "resuming", "stopping", "dismissing"]);

const WORKING: FixStance = {
    kind: "working",
    said: "working",
    ongoing: true,
    retry: false,
    label: "Agent working",
    hint: "An agent is already working on this failure. Open the conversation to watch it.",
};

const READY: FixStance = {
    kind: "ready",
    said: "ready",
    ongoing: true,
    retry: false,
    label: "Fix ready",
    hint: "The fix is written and held on the agent's branch. Open it to review the diff and land it.",
};

const LANDED: FixStance = {
    kind: "landed",
    said: "landed",
    ongoing: false,
    retry: false,
    label: "Fix landed",
    // Not "run the check again": a re-run repeats the commit that failed, which the fix is not in (2026-11-12).
    hint: "The fix is in your workspace. Commit and push it: the next run of the check shows whether it worked.",
};

const WAITING: FixStance = {
    kind: "waiting",
    said: "waiting",
    ongoing: true,
    retry: false,
    label: "Waiting",
    hint: "The fix agent's allowance is spent. Nothing is owed: the turn goes again when the provider's window reopens.",
};

const SCHEDULED: FixStance = {
    kind: "waiting",
    said: "scheduled",
    ongoing: true,
    retry: false,
    label: "Scheduled",
    hint: "The fix agent is booked to start by itself, most often when its model's allowance reopens. Nothing is owed; open it to send it sooner or change when it goes.",
};

// True only for a clean finish (`ready`, or `idle` with a diff); a crashed turn with files also has a diff, but that
// belongs in the ending's hint, not here.
const holdingWork = (agent: AgentSummary): boolean =>
    agent.status === "ready" || (agent.status === "idle" && agent.diff !== undefined && agent.diff.files > 0);

// Each ending's label states the reader's next move, not just what happened; `idle` counts too, since finishing with no
// changed files fixed nothing.
const ENDINGS: Partial<Record<AgentSummary["status"], { readonly said: FixStanceSaid; readonly label: string; readonly why: string }>> = {
    error: { said: "failed", label: "Agent failed", why: "The fix agent's turn failed" },
    interrupted: { said: "interrupted", label: "Interrupted", why: "The fix agent's turn was cut off when the sandbox went away" },
    stopped: { said: "stopped", label: "Stopped", why: "The fix agent was stopped before it finished" },
    idle: { said: "unchanged", label: "Nothing changed", why: "The fix agent finished without changing any files" },
};

// A failed turn the refusal stopped before the model saw a word: it never started, so there is nothing to carry on.
export const turnedAwayAttempt = (agent: AgentSummary): boolean => agent.status === "error" && turnedAwayCode(agent.failureCode);

const ended = (agent: AgentSummary): FixStance => {
    if (turnedAwayAttempt(agent)) {
        return {
            kind: "ended",
            said: "turnedAway",
            ongoing: false,
            retry: true,
            failure: agent.failure,
            label: "Didn't start",
            hint: `The fix agent was turned away before it started${agent.failure === undefined ? "" : `: ${agent.failure}`}. Continuing sends it the whole task again; starting over opens a fresh conversation.`,
        };
    }
    const ending = ENDINGS[agent.status] ?? { said: "over" as const, label: "Agent stopped", why: "The fix agent's turn ended" };
    // File count left behind by a turn that died mid-edit; not a fix, but worth surfacing.
    const files = agent.diff?.files ?? 0;
    const partial = files === 0 ? "" : ` It left ${files} changed file${files === 1 ? "" : "s"} on its branch.`;
    return {
        kind: "ended",
        said: ending.said,
        ongoing: false,
        retry: true,
        failure: agent.failure,
        files,
        label: ending.label,
        // Includes the provider's own failure sentence when present; often the only record of an unwatched run.
        hint: `${ending.why}${agent.failure === undefined ? "" : `: ${agent.failure}`}.${partial} Continuing carries on in the same conversation; starting over opens a fresh one.`,
    };
};

// List order is priority, so a new status is inserted at its rank rather than appended as a trailing if. A spent
// allowance is checked first, ahead of `error`, since it is not a failure and must not offer a retry that spends the
// same allowance again.
const RULES: readonly ((agent: AgentSummary) => FixStance | undefined)[] = [
    (agent) => (agent.status === "error" && agent.failureCode === "rate_limit" ? WAITING : undefined),
    (agent) => {
        const parked = ATTENTION.find((entry) => agent.attention[entry.flag]);
        return parked === undefined ? undefined : needsYou(parked.said, parked.label, `The fix agent is waiting on you: ${parked.why}.`);
    },
    // Bare `awaiting`/`conflict` with no flag raised: parked, with nothing more specific to say.
    (agent) =>
        agent.status === "awaiting" || agent.status === "conflict"
            ? needsYou("needsYou", "Needs you", "The fix agent has stopped and is waiting on you.")
            : undefined,
    (agent) => (IN_FLIGHT.has(agent.status) ? WORKING : undefined),
    // It runs again by itself (a watch, a waiting wake), so neither what it holds nor holding nothing is its last word yet.
    (agent) => (awaitsWake(agent) ? WORKING : undefined),
    (agent) => (holdingWork(agent) ? READY : undefined),
    (agent) => (agent.status === "landed" ? LANDED : undefined),
    // Its task waits in the queue booked for later (a Fix pressed on a model with no allowance left, booked for the
    // reopen): it has not run since, so a card with nothing changed is not an ending. A fix held or landed says so first.
    (agent) => (agent.next?.kind === "send" ? SCHEDULED : undefined),
];

export const fixStance = (agent: AgentSummary): FixStance => {
    for (const rule of RULES) {
        const stance = rule(agent);
        if (stance !== undefined) {
            return stance;
        }
    }
    return ended(agent);
};
