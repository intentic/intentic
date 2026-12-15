import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { TURN_CHECKS_SOURCE } from "@intentic/sandbox-contract/events/agent-ui";
import type { Rule } from "@intentic/sandbox-contract/schemas/settings";
import type { Logger } from "pino";
import type { EditCommandRun } from "../../rules/file-edited.js";
import { conditionHolds } from "../../rules/rules.js";

/* WHAT A REPOSITORY'S OWN `turn` CHECKS FOUND IN A TURN'S CHANGE, said back to it once at Stop. */

// Nothing here holds the turn, its land, a commit or a push: the model reads what was found once, and fixes it or says
// why not. The Claude Code loop says it from the SDK's Stop hook, Codex from its gate's stop; every other loop hears it as
// one more prompt once its last one settles (runtimes/decorators/ending-checks.ts).

// The longest a Stop waits on one check, whatever the check allows itself: past this the turn has sat at its last word
// long enough, and the check is reported as one that could not run.
export const TURN_CHECK_CEILING_MS = 180_000;
// How much of what the checks printed rides back, across all of them: room for a list of findings, not for a log.
export const TURN_CHECK_OUTPUT_BYTES = 6_000;
// What the SDK allows the hook beyond the checks' own ceilings, for reading what the turn changed.
const HOOK_SLACK_SECONDS = 60;

// What the turn changed, as a rule's condition reads it: workspace-relative paths, and the repositories they fall in.
export interface TurnChange {
    readonly paths: readonly string[];
    readonly repos: readonly string[];
}

// One rule's command, run in the repository the rule names, in the turn's own tree.
export type TurnCheckRunner = (command: string, timeoutMs: number, repo: string | undefined) => Promise<EditCommandRun>;

/** The repositories' `turn` checks, bound to one isolated turn (run/harness/harness-hooks.ts). */
export interface TurnChecks {
    // The `turn.ending` rules a repository declared, never one the owner wrote (rules/repo-checks.ts's declaredChecks).
    readonly rules: readonly Rule[];
    // What the conversation's work changed against the commit its checkout stands on, committed and uncommitted alike.
    readonly change: () => Promise<TurnChange>;
    readonly run: TurnCheckRunner;
    // Stamps a rule that reported something, for the date its row on the settings list shows.
    readonly onFired: (rule: Rule) => void;
    // Told how long each check took and what it found, for the perf log: what a check costs a Stop against how often it
    // finds something.
    readonly onRan?: (rule: Rule, ms: number, outcome: EditCommandRun["status"]) => void;
    // Where a fault in reading the change or running a check goes: it costs the turn this one line and nothing else.
    readonly logger: Pick<Logger, "warn">;
}

// What this module adds to the loop's hook set (agent.ts mergeHooks): one Stop matcher, or nothing.
export interface TurnCheckHooks {
    readonly Stop?: HookCallbackMatcher[];
}

// A check that did not pass, and what it printed.
export interface TurnCheckReport {
    readonly rule: Rule;
    readonly run: EditCommandRun;
}

/** Every matching check that did not pass on the turn's change, in the rules' order, each stamped as fired; none when the
 *  turn changed nothing. One at a time, since each reads the whole tree. */
export const turnCheckReports = async (checks: TurnChecks): Promise<TurnCheckReport[]> => {
    const change = await checks.change();
    if (change.paths.length === 0) {
        return [];
    }
    const reports: TurnCheckReport[] = [];
    for (const rule of checks.rules) {
        if (rule.action.kind !== "command" || !conditionHolds(rule.when, change)) {
            continue;
        }
        const from = performance.now();
        const run = await checks.run(rule.action.command, Math.min(rule.action.timeoutMs, TURN_CHECK_CEILING_MS), rule.when?.repo);
        checks.onRan?.(rule, performance.now() - from, run.status);
        if (run.status !== "passed") {
            checks.onFired(rule);
            reports.push({ rule, run });
        }
    }
    return reports;
};

// The end of what a check printed, within `bytes`; the end is where a check sums up.
const tailOf = (output: string, bytes: number): string => {
    const trimmed = output.trim();
    return trimmed.length <= bytes ? trimmed : `…${trimmed.slice(-bytes)}`;
};

const named = (rule: Rule): string => `"${rule.label}"${rule.when?.repo === undefined || rule.when.repo === "root" ? "" : ` in ${rule.when.repo}`}`;

/** The one thing said back at Stop: each check that found something, by its label, with what it printed, then each that
 *  could not run, worded as a fact about the command rather than a verdict on the change, since nobody should be sent to
 *  repair what nothing measured. */
export const turnChecksNote = (reports: readonly TurnCheckReport[]): string => {
    const share = Math.floor(TURN_CHECK_OUTPUT_BYTES / Math.max(reports.length, 1));
    const found = reports.filter(({ run }) => run.status === "failed");
    const unrun = reports.filter(({ run }) => run.status !== "failed");
    const command = (rule: Rule): string => (rule.action.kind === "command" ? rule.action.command : "");
    return [
        found.length > 0
            ? "As this turn ends, the checks the repositories you changed declare for that moment ran once on your change, and attribute these findings to it:"
            : "As this turn ends, the checks the repositories you changed declare for that moment were to run once on your change, and could not:",
        ...found.map(({ rule, run }) => `${named(rule)}:\n${tailOf(run.output, share)}`),
        ...unrun.map(({ rule, run }) => `${named(rule)} could not run (\`${command(rule)}\`): ${tailOf(run.output, share)}. That is not a verdict on the change.`),
        found.length > 0
            ? "Fix the ones that are yours now, or say plainly why one is not. Nothing is refused, and this is said once."
            : "Nothing is refused, and this is said once.",
    ].join("\n\n");
};

// Who said the notice a turn's transcript carries where the checks were said back (`agentNotice.source`), the boundary
// a report reads its real closing from (turn-runs.ts closingOf): the model's answer to the checks comes after it.
export { TURN_CHECKS_SOURCE };

// A check by its label alone, for the transcript's line: the repository only where the turn's checks span several.
const shortNames = (reports: readonly TurnCheckReport[]): string => {
    const repos = new Set(reports.map(({ rule }) => rule.when?.repo ?? "root"));
    return reports.map(({ rule }) => (repos.size > 1 ? named(rule) : rule.label)).join(", ");
};

/** The notice row itself: one plain line for a reader of the transcript, with the note the model was told behind it
 *  (`sent`, disclosed under the row), since the note rode to the model and nowhere else. */
export const turnChecksNotice = (reports: readonly TurnCheckReport[], sent = turnChecksNote(reports)): AgentEvent => {
    const found = reports.filter(({ run }) => run.status === "failed");
    const unrun = reports.filter(({ run }) => run.status !== "failed");
    const line =
        found.length > 0
            ? `Checks found problems in this change (${shortNames(found)})${unrun.length > 0 ? `, and ${shortNames(unrun)} could not run` : ""}. Sent to the agent.`
            : `Checks could not run on this change (${shortNames(unrun)}). The agent was told.`;
    // A muted line either way: the agent, not the reader, is the one asked to act on it.
    return { kind: "agent_notice", level: "info", source: TURN_CHECKS_SOURCE, text: line, sent };
};

// What the SDK allows a Stop's first step (main-catch-up.ts): a rebase onto the main line, the land's own pre-sync.
const FIRST_STEP_SECONDS = 120;

/** The repositories' `turn` checks as a Stop matcher (agent.ts mergeHooks), beside the checklist note
 *  (stop-notes/checklist-close.ts).
 *  Wires no checks for a turn in the shared tree, whose working tree carries everyone's uncommitted work, or for one no
 *  adopted repository declares a `turn` check for. `say` puts the notice row in the turn's transcript. `first` runs
 *  before the checks in the same callback, since the SDK runs a Stop's hooks side by side and it may rebase the tree the
 *  checks read: a reason it answers keeps the turn going, and the checks wait for the Stop that follows. */
export const turnCheckHooks = (
    checks: TurnChecks | undefined,
    isolated: boolean,
    say?: (event: AgentEvent) => void,
    first?: () => Promise<string | undefined>,
): TurnCheckHooks => {
    const checking = checks !== undefined && isolated && checks.rules.length > 0;
    if (!checking && first === undefined) {
        return {};
    }
    // Once per turn, whatever was found: a second Stop is the model's answer to the first, and asking again would turn
    // a report into a gate. A closure per turn, like every other memory in this hook set.
    let ran = false;
    return {
        Stop: [
            {
                // Sized to the checks' own ceilings, so a slow check is reported as one that could not run before the SDK
                // abandons the hook that waits on it.
                timeout: (checking ? Math.ceil((checks.rules.length * TURN_CHECK_CEILING_MS) / 1000) : 0) + HOOK_SLACK_SECONDS + (first === undefined ? 0 : FIRST_STEP_SECONDS),
                hooks: [
                    async (input) => {
                        if (input.hook_event_name !== "Stop") {
                            return {};
                        }
                        const reason = await first?.();
                        if (reason !== undefined) {
                            return { decision: "block", reason };
                        }
                        if (!checking || ran) {
                            return {};
                        }
                        ran = true;
                        try {
                            const reports = await turnCheckReports(checks);
                            if (reports.length === 0) {
                                return {};
                            }
                            say?.(turnChecksNotice(reports));
                            return { hookSpecificOutput: { hookEventName: "Stop", additionalContext: turnChecksNote(reports) } };
                        } catch (error) {
                            // Never a failed Stop: a check that cannot be run is no reason to keep the turn from ending.
                            checks.logger.warn({ err: error }, "turn checks: could not run the repositories' turn checks, so the turn ends without them");
                            return {};
                        }
                    },
                ],
            },
        ],
    };
};
