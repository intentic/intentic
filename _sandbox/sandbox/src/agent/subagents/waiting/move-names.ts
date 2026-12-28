import { z } from "zod";

/* THE MOVES A CONVERSATION MAKES ON THE WORK IT STARTED, BY NAME (2026-12-28). One table (moves.ts) is what the agent's
   tools (subagent-wait.ts), the `agents` and `contacts` commands (children.routes.ts) and the parent's door for its runners
   (runners/fleet/runner-subagents.routes.ts) all call, and one wrap over it picks where each move runs (parent-forward.ts).
   These names are also what a runner sends its parent, and the two are updated apart: they are the names the tools had
   before the nine of today, so a move is never renamed, only added, and one a parent does not know is served on the
   runner. What the tools are called is subagent-wait.ts's to change. */

// The fan-out moves' names from before 2026-12-19, which a runner not yet updated still sends.
const RENAMED: ReadonlyMap<string, string> = new Map([
    ["workflow", "fanout"],
    ["workflow_status", "fanout_status"],
    ["workflow_stop", "fanout_stop"],
]);

/** One move asked for: its name in the table, and what it is asked. */
export interface MoveAsked {
    readonly name: string;
    readonly args: Readonly<Record<string, unknown>>;
}

// A fan-out's run id, which nothing else is named like (workflows/script-runs.ts mints it).
const RUN_ID = /^wfr-/u;
export const isRunId = (name: string): boolean => RUN_ID.test(name);

const WaitSchema = z.looseObject({ target: z.string().optional(), targets: z.array(z.string()).optional(), timeoutSeconds: z.number().optional() });
const ChildSchema = z.looseObject({ child: z.string() });

// How long a wait on a run lasts: the wait's own default and ceiling (wait-tool.ts), and 0 to answer at once.
const RUN_WAIT_DEFAULT_S = 600;
const RUN_WAIT_MAX_S = 1800;

/**
 * The move a call asks for. A wait or a cancel naming a fan-out's run is that run's own move, whoever asks and whichever
 * build it runs: a runner's older tools are told of runs by today's words.
 */
export const moveAsked = (name: string, args: Readonly<Record<string, unknown>>): MoveAsked => {
    const move = RENAMED.get(name) ?? name;
    if (move === "wait") {
        const { target, targets, timeoutSeconds } = WaitSchema.safeParse(args).data ?? {};
        const run = target ?? (targets?.length === 1 ? targets[0] : undefined);
        return run !== undefined && isRunId(run) ? { name: "fanout_status", args: { run, waitSeconds: Math.min(Math.max(0, timeoutSeconds ?? RUN_WAIT_DEFAULT_S), RUN_WAIT_MAX_S) } } : { name: move, args };
    }
    if (move === "cancel") {
        const run = ChildSchema.safeParse(args).data?.child;
        return run !== undefined && isRunId(run) ? { name: "fanout_stop", args: { run } } : { name: move, args };
    }
    return { name: move, args };
};
