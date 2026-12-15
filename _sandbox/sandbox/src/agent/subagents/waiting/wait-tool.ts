import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { sdk } from "../../../engines/claude-sdk.js";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import { opt } from "../../../opt.js";
import { backgroundJobOf } from "../../tools/jobs/background-jobs.js";
import type { JobReport } from "../../tools/jobs/job-report.js";
import { outputPattern } from "./output-lines.js";
import type { SubagentWaitUntil } from "../subagents.js";
import { NO_TARGET, waitTargetOf, waitTargetsOf } from "./wait-targets.js";
import {
    type ChildLookups,
    type ChildrenWaitAnswer,
    childrenWaitAnswer,
    untailed,
    waitForChildren,
    waitForNamedWork,
    waitForWork,
    workWaitAnswer,
} from "./work-wait.js";

// The `wait` tool, apart from the server it is mounted on (subagent-wait.ts). A tool, not a CLI: a blocking shell command
// would hit the soft-timeout and become the polling it replaces.

// Long enough for a real run, short enough to return if forgotten; a longer wait means calling again. Out-of-range
// timeouts are clamped in the handler, never refused by the schema: a refused call costs the model a retry.
const DEFAULT_TIMEOUT_S = 600;
const MAX_TIMEOUT_S = 1800;

// The tool's whole answer as one JSON text block, so the model can branch on `outcome` without parsing prose.
const asText = (json: string) => ({ content: [{ type: "text" as const, text: json }] });

const UNTIL = z.enum(["blocked", "finished"]);
const DEFAULT_UNTIL: readonly SubagentWaitUntil[] = ["blocked", "finished"];

// `until` as a pattern: what it is matched against, from where, and what else still ends the wait.
const UNTIL_WORDS =
    'Which states end the wait; default ["blocked","finished"]. Or, for one background command named as `target`, a ' +
    "JavaScript regular expression: the wait returns with outcome `matched` and the `match` at the first complete output " +
    "line that matches (a line at a time, colours removed, case-sensitive unless it starts with (?i)), read from the start " +
    "or past your last match, so waiting again finds the next. The command exiting, or sitting at a prompt, still ends it.";

// What a pattern names a wait on anything but one command with.
const PATTERN_ON_ONE_COMMAND =
    "`until` as a pattern reads one background command's output: name that command's ID as `target`. A subagent, \"any\", \"all\" or `targets` take until as states.";

const NOTHING_TO_WAIT_FOR =
    "Nothing to wait for: no subagent or background command of this conversation is still running under that id, or its ending was already reported.";

// What the wait tool tells the model it does, in one place outside the server it is mounted on. Cut by half on
// 2026-11-30, since every turn that may delegate sends it with every request: each rule kept stops a failure seen in
// turns (building on an unchecked report, waiting forever on a prompt or a handed question, re-giving a paused child's
// task, reading logs between waits), and how `until` matches is that field's own.
const WAIT_WORDS =
    "Wait until work you started here needs you: a subagent, or a command you ran with run_in_background. Returns when " +
    "the target is blocked on input (a question or permission) or finishes. For an agent: its status, its last `report`, " +
    "`verification` (whether anything checked that work: `verified`, " +
    "`unproven`, `failing` or `no-code`; read it before building on the report, which is a claim, not a result) and " +
    "`landing` (in your checkout already, or held where it clashed with your edits, for merge). An agent `paused` has not " +
    "finished: the sandbox runs it again by itself, so cancel it before giving its task to another. For a command: its " +
    "exit code, output tail and full log file; one sitting at a prompt returns `blocked` with `waitingForInput`, and " +
    'waiting again will not end it. Target one id or "any"; `targets`, or "all" for every child still running, waits on ' +
    "several as one and comes back early only for trouble, so a fan-out costs one wake. A question already handed to you " +
    "is not handed again: answer it, or the wait parks. Use this instead of sleeping or polling. On timeout it returns " +
    "`progress`, what moved since your last wait: call it again, as there is nothing to look up between waits. It returns " +
    "early with outcome `message` when something is said into your turn.";

export interface WaitToolDeps {
    // The conversation whose children and commands this turn may wait on; a parent supervises only its own.
    readonly conversationId: string | undefined;
    // Where its children and background commands are held, the queue a report a wait took is withdrawn from, and the
    // events a name not found yet is looked for again on (wait-targets.ts).
    readonly conversations: Pick<ConversationActors, "holdings" | "queued" | "send" | "observe">;
    // The turn's own abort; a parked wait settles when the turn is stopped.
    readonly signal: AbortSignal;
    // What a wait reads of a spawned child beyond its row: its question, whole report, landing, machine and result.
    readonly lookups: ChildLookups;
    // The text an answer is handed over in, from its JSON: its reports bounded to fit one tool result
    // (report-bound.ts fitWaitAnswer); absent, the JSON as it is.
    readonly answerText?: (json: string) => string;
    // How long a name that matches nothing yet is given to appear before the wait answers it unknown (wait-targets.ts);
    // absent, its few seconds.
    readonly appearMs?: number;
}

// A wait on several children as one (work-wait.ts waitForChildren): `targets`, or every live child for "all".
const waitOnMany = async (
    deps: WaitToolDeps,
    conversationId: string,
    targets: readonly string[] | undefined,
    timeoutMs: number,
): Promise<ChildrenWaitAnswer & { readonly jobs?: readonly object[]; readonly job?: object }> => {
    const mixed = targets?.some((id) => backgroundJobOf(deps.conversations, conversationId, id) !== undefined) === true;
    const many = mixed && targets !== undefined
        ? await waitForNamedWork(deps.conversations, conversationId, { targets, until: DEFAULT_UNTIL, timeoutMs, signal: deps.signal })
        : await waitForChildren(deps.conversations, conversationId, { ...opt("targets", targets), timeoutMs, signal: deps.signal });
    const said = childrenWaitAnswer(many, deps.lookups);
    const command = "job" in many && many.job !== undefined
        ? workWaitAnswer({ outcome: many.outcome === "failed" ? "finished" : many.outcome, job: many.job }, deps.lookups)
        : {};
    // A timeout's progress already says each command's last lines.
    const told = (job: JobReport): object => (many.progress === undefined ? job : untailed(job));
    return {
        ...said,
        ...command,
        outcome: said.outcome,
        ...opt("jobs", "jobs" in many ? many.jobs.map(told) : undefined),
        ...opt("job", "jobs" in many && many.job !== undefined ? told(many.job) : undefined),
        ...opt("note", many.outcome === "unknown-target" ? NOTHING_TO_WAIT_FOR : undefined),
    };
};

// What `until` asks for: the states that end the wait, with the pattern a command's output is read for where it named
// one, or why the pattern it named is none.
type UntilAsked = { readonly states: readonly SubagentWaitUntil[]; readonly pattern?: RegExp } | { readonly refused: string };

const UntilSchema = z.union([z.array(UNTIL).min(1), z.string().min(1)]).optional();

const untilAsked = (until: z.infer<typeof UntilSchema>): UntilAsked => {
    if (until === undefined) {
        return { states: DEFAULT_UNTIL };
    }
    if (Array.isArray(until)) {
        return { states: until };
    }
    const pattern = outputPattern(until);
    return pattern instanceof RegExp ? { states: DEFAULT_UNTIL, pattern } : { refused: pattern.error };
};

// A wait on one target, or on "any": a pattern only on a background command.
const waitOnOne = async (
    deps: WaitToolDeps,
    conversationId: string,
    name: string | undefined,
    asked: { readonly states: readonly SubagentWaitUntil[]; readonly pattern?: RegExp },
    timeoutMs: number,
): Promise<object> => {
    // A command's ID is exact, so a pattern on anything else is refused before a child's name is looked for.
    if (asked.pattern !== undefined && (name === undefined || backgroundJobOf(deps.conversations, conversationId, name) === undefined)) {
        return { outcome: "refused", note: PATTERN_ON_ONE_COMMAND };
    }
    const target = await waitTargetOf(deps.conversations, conversationId, name, deps.signal, deps.appearMs);
    if (target === undefined) {
        return { outcome: "unknown-target", note: NO_TARGET };
    }
    const result = await waitForWork(deps.conversations, conversationId, {
        ...opt("target", target === "any" ? undefined : target),
        until: asked.states,
        timeoutMs,
        signal: deps.signal,
        ...opt("pattern", asked.pattern),
    });
    // The shared answer's own note, where it has one, says more than the generic one.
    return { ...opt("note", result.outcome === "unknown-target" ? NOTHING_TO_WAIT_FOR : undefined), ...workWaitAnswer(result, deps.lookups) };
};

/** The wait tool: on one target, several, "any" or "all", for states or, on one command, a line of its output. */
export const waitTool = (deps: WaitToolDeps) =>
    sdk().tool(
        "wait",
        WAIT_WORDS,
        {
            // Optional because `targets` stands in for it: required, it refused every call naming only `targets`, the
            // way the description tells the model to wait on several (26 failed calls in 25 conversations, 10-16..10-26).
            target: z
                .string()
                .min(1)
                .optional()
                .describe('A subagent\'s id (from spawn, or your runtime\'s own agent call), a background command\'s ID, "any" or "all". Leave it out with `targets`.'),
            targets: z
                .array(z.string().min(1))
                .min(1)
                .optional()
                .describe("Several subagent or background command ids, waited on as one."),
            until: UntilSchema.describe(UNTIL_WORDS),
            timeoutSeconds: z.number().optional().describe(`Default ${DEFAULT_TIMEOUT_S}; clamped to 5..${MAX_TIMEOUT_S} seconds`),
        },
        async (args) => {
            const told = (json: string) => asText(deps.answerText?.(json) ?? json);
            if (deps.conversationId === undefined) {
                return asText(JSON.stringify({ outcome: "unknown-target", note: "This turn has no conversation, so it has no children to wait on." }));
            }
            const asked = untilAsked(args.until);
            if ("refused" in asked) {
                return asText(JSON.stringify({ outcome: "refused", note: asked.refused }));
            }
            const timeoutMs = Math.round(Math.min(Math.max(5, args.timeoutSeconds ?? DEFAULT_TIMEOUT_S), MAX_TIMEOUT_S) * 1000);
            if (args.targets === undefined && args.target !== "all") {
                return told(JSON.stringify(await waitOnOne(deps, deps.conversationId, args.target, asked, timeoutMs)));
            }
            if (asked.pattern !== undefined) {
                return asText(JSON.stringify({ outcome: "refused", note: PATTERN_ON_ONE_COMMAND }));
            }
            const targets = await waitTargetsOf(deps.conversations, deps.conversationId, args.targets, deps.signal, deps.appearMs);
            return told(JSON.stringify(await waitOnMany(deps, deps.conversationId, targets, timeoutMs)));
        },
        // Moves only which endings this conversation was told, marked as a wait settles, so parallel waits never share one.
        { annotations: toolAnnotations("read") },
    );
