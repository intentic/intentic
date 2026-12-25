import { z } from "zod";
import { AgentHarnessSchema, AgentProviderSchema } from "@intentic/sandbox-contract/schemas/agent";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { sdk } from "../../../engines/claude-sdk.js";
import { opt } from "../../../opt.js";
import { ResultValueSchema } from "../child-result.js";
import { MAX_CALLS } from "./script-run-calls.js";
import {
    DEFAULT_CONCURRENCY,
    MAX_CONCURRENCY,
    type ScriptRunDoor,
    type ScriptRunRefusal,
    type ScriptRunStart,
    type ScriptRunStatus,
    type ScriptRunStopped,
} from "./script-runs.js";

// The fan-out tools a delegating turn gets on its `subagents` server (subagent-wait.ts): start a run, read or wait on
// one, stop one. The run itself is script-runs.ts.
// Named `workflow`, `workflow_status` and `workflow_stop` until 2026-12-19; fanout-tool-names.ts keeps the old
// names reaching these.

const MAX_WAIT_S = 1800;

// Cut by half on 2026-11-30, since every turn that may delegate sends it with every request: what the platform does by
// itself (a worker's work landing, a run surviving a restart) and what each field says is theirs.
const FANOUT_WORDS =
    "Run a fan-out: a script that coordinates subagents, so many of them cost one call. It opens with `export const meta = " +
    '{ name: "…", description: "…", phases: [{ title: "…" }] }`; the rest is an async function body: `await agent(prompt, ' +
    "{ label, provider, model, schema, paths, avoidAccounts })` starts a subagent and resolves to its report, or to its value matching " +
    "`schema`; `parallel([() => agent(…), …])` waits for all, a failed one as null; `pipeline(items, item => agent(…), " +
    "found => agent(…))` takes each item through every stage in turn; `phase(title)` and `log(…)` mark progress; `args` is " +
    "what you pass, and what the body returns is the result. It answers a run id at once, and the run's ending wakes this " +
    `conversation. No clock, randomness, files or network: only these calls, at most ${MAX_CALLS}.`;

// Any JSON the script reads as `args`: an object or a list, as the run's caller passes it.
const ARGS_FIELD = z.union([z.looseObject({}), z.array(z.unknown())]).optional().describe("What the script reads as `args`.");

// Whatever a fan-out tool answers, as one JSON text block the model can branch on.
type FanoutAnswer = ScriptRunStart | ScriptRunStatus | ScriptRunRefusal | ScriptRunStopped;
// A type, not an interface: the SDK's result type has an index signature, which only a type literal meets implicitly.
type TextResult = { content: [{ type: "text"; text: string }] };
const answer = (payload: FanoutAnswer): TextResult => ({ content: [{ type: "text", text: JSON.stringify(payload) }] });

/** The fan-out tools over this turn's door to its runs. */
export const fanoutTools = (door: ScriptRunDoor, signal: AbortSignal) => [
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
    sdk().tool(
        "fanout_status",
        "Where a fan-out of yours stands: its phase, how many of its calls are running, done, failed or handed back from " +
            "an earlier run, each worker's subagent id (wait, send or cancel it like any you spawned), its log, and once it " +
            "ends, what it returned or the error it ended on. `waitSeconds` waits that long for it to end first, and returns " +
            "early, with waitOutcome `message`, when something is said into your turn (as the wait tool does): read it, then call again.",
        {
            run: z.string().min(1).describe("The run's id, from fanout."),
            waitSeconds: z.number().min(0).max(MAX_WAIT_S).optional().describe(`How long to wait for it to end first; default 0, at most ${MAX_WAIT_S}.`),
        },
        async (input) => answer(await door.status(input.run, Math.round((input.waitSeconds ?? 0) * 1000), signal)),
        { annotations: toolAnnotations("read") },
    ),
    sdk().tool(
        "fanout_stop",
        "Stop a fan-out of yours: its script ends, its subagents still working are stopped, and what they wrote stays in " +
            "their worktrees. Its ending wakes you as usual, and `resume` with its id later keeps every call it finished.",
        { run: z.string().min(1).describe("The run's id, from fanout.") },
        async (input) => answer(door.stop(input.run)),
        { annotations: toolAnnotations("destructive") },
    ),
];
