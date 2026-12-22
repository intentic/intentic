import { z } from "zod";

// WHAT A CONVERSATION LEAVES GOING BESIDE ITS TURN, as its card carries it (AgentSummarySchema): the commands it left
// running in the background, and the fan-outs (its own scripts of subagents, the `fanout` tool) it started, which keep
// starting subagents of their own while the conversation rests. Both outlive the turn that started them, so both are a
// person's to stop from the card. The descriptions below are part of the extension API's wire record (schemas/agents),
// so their words change with a minor of it (2.83.0 renamed a "workflow run" a fan-out), not on their own.

// In memory only: a daemon restart leaves transcript rows naming jobs this list no longer carries.
export const AgentJobsSchema = z
    .array(
        z.object({
            id: z.string().describe("The daemon's handle for this job, the one its transcript row names."),
            label: z.string().describe("What the job is, in the agent's own words when it gave any, else its command on one line."),
            session: z.string().describe("The terminal session its pane runs in, which is what opening it focuses."),
            startedAt: z.number().describe("When it started, in milliseconds."),
            endedAt: z.number().optional().describe("When the command exited, in milliseconds. Absent while it runs."),
            exitCode: z.number().int().optional().describe("The code it exited with. Absent while it runs, or when its exit left none."),
            // What the turn that left it running decided about it (agent/tools/jobs/job-fates.ts): one of these, or none
            // while its turn is still going.
            watch: z
                .string()
                .optional()
                .describe(
                    "The watch its exit wakes this conversation through. Present once the turn that left it running has ended and the conversation is waiting on it.",
                ),
            handed: z
                .boolean()
                .optional()
                .describe(
                    "Left running for the person: the agent kept it for them with the `keep` tool (or it holds a port this conversation already left them), so it outlives the turn, wakes nothing and is theirs to stop.",
                ),
            ports: z.array(z.number().int()).optional().describe("The ports it was listening on when its turn ended."),
            stoppedBy: z
                .enum(["turn", "person", "agent"])
                .optional()
                .describe(
                    "Who stopped it: the sandbox, when the turn that used it ended without handing it over; a person; or the agent itself. Present from the moment the stop is asked. Absent for a job that exited by itself.",
                ),
            // agent/tools/jobs/input-wait.ts: told from /proc, never from what it printed, since a prompt can go
            // straight to the terminal or sit in a pipe.
            inputWait: z
                .object({
                    since: z.number().describe("When it went still, in milliseconds."),
                    program: z.string().describe("The process blocked reading the terminal, as its command line."),
                })
                .optional()
                .describe(
                    "Present while it sits blocked reading its terminal with nothing moving: a prompt nobody in the sandbox will answer, which only stopping it or a person typing into its terminal ends. Absent while it runs on, and once it ends.",
                ),
        }),
    )
    .optional()
    .describe(
        "Commands this conversation left running in the background, and how the most recent ones ended. Absent means none since the daemon started. A job is running exactly while it has no end.",
    );

// In memory, as the runs are (agent/subagents/workflows/live-runs.ts): a run a restart picks up is listed again as it goes
// on. A run is a script, not a turn: it keeps starting subagents while the conversation itself rests.
export const AgentScriptRunsSchema = z
    .array(
        z.object({
            id: z.string().describe("The run's id, the one its agent was given (`wfr-…`)."),
            name: z.string().describe("The fan-out's name, from its script's `meta`."),
            calls: z.number().int().min(0).describe("How many subagents it has started so far. One run starts at most 200."),
            working: z.number().int().min(0).describe("How many of its subagents are at work now."),
            failed: z.number().int().min(0).describe("How many of its calls failed or were stopped."),
            phase: z.string().optional().describe("The phase its script last marked."),
            startedAt: z.number().describe("When it started, in milliseconds."),
        }),
    )
    .optional()
    .describe(
        "Fan-outs this conversation started that are still going. A fan-out starts subagents of its own until its script ends, whether or not the conversation is running, so stopping its subagents one at a time does not end it: it starts the next. Stopping the fan-out does (`stopFamily`). Absent means none.",
    );
export type AgentScriptRun = NonNullable<z.infer<typeof AgentScriptRunsSchema>>[number];

// Naming a run stops only that run and its subagents; naming none stops everything the conversation has going.
export const AgentStopFamilySchema = z.object({
    id: z.string().min(1).describe("Which conversation."),
    run: z.string().min(1).optional().describe("One of its fan-outs, by the id its card carries. Absent stops its turn, every fan-out and every agent below it."),
});

export const AgentFamilyStoppedSchema = z.object({
    turn: z.boolean().describe("Whether its own turn was running and was stopped."),
    runs: z.number().int().min(0).describe("How many fan-outs were stopped: its own, and those of the agents below it."),
    agents: z.number().int().min(0).describe("How many agents below it had work stopped: a running turn, a start still waiting, a re-run the sandbox had booked."),
});
export type AgentFamilyStopped = z.infer<typeof AgentFamilyStoppedSchema>;

// Outside conditions a conversation is parked on; a finished-looking card can restart itself when one fires, and an
// armed watch keeps a hosted machine (and its bill) awake. The check command itself never rides the wire, since it
// may hold a secret.
export const AgentWatchesSchema = z
    .array(
        z.object({
            id: z.string().describe("The daemon's handle for this watch, the same one the agent was given when it armed it."),
            note: z.string().describe("The agent's own line on what it is waiting for."),
            intervalSeconds: z.number().int().min(1).describe("How often the check runs; the whole wait where there is none."),
            once: z.literal(true).optional().describe("It checks nothing: the agent set itself a time, which comes at `deadlineAt`."),
            deadlineAt: z.number().describe("When it gives up and wakes the conversation anyway, in milliseconds. Every watch has one."),
        }),
    )
    .optional()
    .describe(
        "Outside conditions this conversation is parked on, each of which will wake it. Absent means none, which is nearly every conversation: an armed watch is why a finished-looking agent starts working by itself, and why a hosted machine will not go idle.",
    );
