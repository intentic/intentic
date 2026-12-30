import { z } from "zod";
import { AgentHarnessSchema, AgentProviderSchema } from "@intentic/sandbox-contract/schemas/agent";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { sdk } from "../../../engines/claude-sdk.js";
import { opt } from "../../../opt.js";
import { ResultValueSchema } from "../child-result.js";
import { answer, move, type ServerTool } from "../waiting/moves.js";
import { MAX_CALLS } from "./script-run-calls.js";
import {
    DEFAULT_CONCURRENCY,
    MAX_CONCURRENCY,
    type ScriptRunDoor,
    type ScriptRunRefusal,
} from "./script-runs.js";

// The fan-out moves of a delegating turn (waiting/moves.ts): start a run, read or wait on one, stop one. The first is
// also the `fanout` tool of its `subagents` server, under the words here. The run itself is script-runs.ts.

const MAX_WAIT_S = 1800;

// Cut by half on 2026-11-30, since every turn that may delegate sends it with every request: what the platform does by
// itself (a worker's work landing, a run surviving a restart) and what each field says is theirs.
const FANOUT_WORDS =
    "Run a fan-out: a script that coordinates subagents, so many of them cost one call. It opens with `export const meta = " +
    '{ name: "…", description: "…", phases: [{ title: "…" }] }`; the rest is an async function body: `await agent(prompt, ' +
    "{ label, provider, model, schema, paths, answerOnly, avoidAccounts })` starts a subagent and resolves to its report, or to its value matching " +
    "`schema`, and `answerOnly: true` starts one that answers from its prompt alone at once, with no copy of the workspace's files; " +
    "`parallel([() => agent(…), …])` waits for all, a failed one as null; `pipeline(items, item => agent(…), " +
    "found => agent(…))` takes each item through every stage in turn; `phase(title)` and `log(…)` mark progress; `args` is " +
    "what you pass, and what the body returns is the result. It answers a run id at once, and the run's ending wakes this " +
    `conversation. No clock, randomness, files or network: only these calls, at most ${MAX_CALLS}.`;

// Any JSON the script reads as `args`: an object or a list, as the run's caller passes it.
const ARGS_FIELD = z.union([z.looseObject({}), z.array(z.unknown())]).optional().describe("What the script reads as `args`.");

/** The fan-out moves over this turn's door to its runs. */
export const fanoutMoves = (door: ScriptRunDoor, signal: AbortSignal): ServerTool[] => [
    sdk().tool(
        "fanout",
        FANOUT_WORDS,
        {
            script: z.string().min(1).optional().describe("The script itself."),
            scriptPath: z.string().min(1).optional().describe("Instead of `script`: a file in your working tree."),
            args: ARGS_FIELD,
            provider: AgentProviderSchema.optional().describe("A call's provider when it names none; with `model`."),
            model: z.string().min(1).optional().describe("A call's model when it names none; with `provider`."),
            harness: AgentHarnessSchema.optional().describe("A call's loop when it names no provider."),
            effort: z.string().optional().describe("How hard a call thinks when it names no provider."),
            concurrency: z.number().int().min(1).max(MAX_CONCURRENCY).optional().describe(`Subagents working at once; default ${DEFAULT_CONCURRENCY}.`),
            resume: z.string().min(1).optional().describe("An earlier run's id: its finished calls with unchanged prompt and options are handed back."),
        },
        async (input) => {
            const args = input.args === undefined ? undefined : ResultValueSchema.safeParse(input.args);
            if (args !== undefined && !args.success) {
                return answer({ ok: false, message: "`args` must be JSON." } satisfies ScriptRunRefusal);
            }
            if ((input.provider === undefined) !== (input.model === undefined)) {
                return answer({ ok: false, message: "Name the run's `provider` and `model` together, or neither." } satisfies ScriptRunRefusal);
            }
            const defaults =
                input.provider === undefined || input.model === undefined
                    ? undefined
                    : { provider: input.provider, model: input.model, ...opt("harness", input.harness), ...opt("effort", input.effort) };
            return answer(
                await door.start({
                    ...opt("script", input.script),
                    ...opt("scriptPath", input.scriptPath),
                    ...opt("args", args?.data),
                    ...opt("defaults", defaults),
                    ...opt("concurrency", input.concurrency),
                    ...opt("resume", input.resume),
                }),
            );
        },
        // Commits allowance to every subagent it starts, and nothing later gives it back.
        { annotations: toolAnnotations("destructive") },
    ),
    // Read and stopped under the tools every other work is (waiting/subagent-wait.ts `wait` and `stop`).
    move("fanout_status", { run: z.string().min(1), waitSeconds: z.number().min(0).max(MAX_WAIT_S).optional() }, async (input) =>
        answer(await door.status(input.run, Math.round((input.waitSeconds ?? 0) * 1000), signal)),
    ),
    move("fanout_stop", { run: z.string().min(1) }, (input) => answer(door.stop(input.run))),
];
