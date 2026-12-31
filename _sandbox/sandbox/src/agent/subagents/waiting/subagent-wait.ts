import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { join } from "node:path";
import { parseJsonWith } from "@intentic/base/json";
import { HISTORY_ROOT } from "@intentic/constants";
import { AgentHarnessSchema, AgentProviderSchema } from "@intentic/sandbox-contract/schemas/agent";
import { type ToolEffect, toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { sdk } from "../../../engines/claude-sdk.js";
import { loadedTools, type ToolLoading } from "../../../engines/tool-loading.js";
import { opt } from "../../../opt.js";
import { backgroundJobOf } from "../../tools/jobs/background-jobs.js";
import type { OwnLane } from "../children.js";
import { ResultValueSchema, resultValidator } from "../child-result.js";
import { CHILD_BRIEF_WORDS } from "../starting/child-preamble.js";
import { isRunId } from "./move-names.js";
import { answer, type Moves, movesOf, type MovesRoute, type ServerTool, type SubagentMoveDeps, subagentMoves, type ToolExtra, type ToolResult, waitMove } from "./moves.js";
import { fitRunResult, reportBoundOf } from "./report-bound.js";
import { SPAWN_FIELDS, SPAWN_HARNESS_WORDS } from "./spawn-args.js";
import { WAIT_FIELDS, WAIT_WORDS } from "./wait-tool.js";

/* THE `subagents` SERVER AS A MODEL READS IT: ONE TOOL PER VERB (2026-12-28). Fourteen tools said the same few verbs once
   per kind of thing they act on (a subagent, a fan-out, a command, a task in another sandbox), and each contact mounted a
   `delegate` of its own beside them. Over 14 days `wait` was called 6,871 times and `stop` 1,064, `fanout_stop` 8 and
   `delegate` 12, and every one of their schemas rode along. A verb takes whatever the conversation has now, and the kind
   is read off what was named: a command's ID, a subagent's id, a fan-out's run id. Each tool is one or two of the moves
   underneath (moves.ts), which keep their own names, since a runner and its parent are updated apart.
   A tool's words say what it does and answers; what each call then does is the move's. */

export interface SubagentWaitDeps extends SubagentMoveDeps {
    // Which of the server's tools ride every request (engines/tool-loading.ts); absent loads them all.
    readonly loading?: ToolLoading;
    // The provider and model this turn runs on (child-spec.ts parentLaneOf), which the spawn's words name as what a child
    // naming neither runs on; absent, they ask for both.
    readonly lane?: OwnLane | undefined;
}

/** What a tool here answers where its move is not one this turn is offered, which a turn's own mount never asks for. */
const NOT_OFFERED: ToolResult = answer({ ok: false, message: "This turn is not offered that." });

const made = async (moves: Moves, name: string, args: Readonly<Record<string, unknown>>, extra: ToolExtra): Promise<ToolResult> =>
    (await moves.make(name, args, extra)) ?? NOT_OFFERED;

const served = <Shape extends z.ZodRawShape>(
    name: string,
    words: string,
    fields: Shape,
    effect: ToolEffect,
    run: (args: z.infer<z.ZodObject<Shape>>, extra: ToolExtra) => Promise<ToolResult>,
): ServerTool => {
    const schema = z.object(fields);
    return sdk().tool(name, words, fields, async (args, extra) => run(schema.parse(args), extra), { annotations: toolAnnotations(effect) });
};

const CHILD_FIELD = { child: z.string().min(1).describe("The subagent's id, from spawn.") };

const PROVIDERS_WORDS =
    "List connected providers, models, remaining allowances, active agents and recent exhaustion. Known exhausted models are omitted and cannot be spawned. Unmetered providers are identified. The budget reports how many children fit; excess starts wait until allowance is available. Unmeasured providers start one child before admitting more.";

// A child naming no provider or model inherits its parent’s lane.
const ownLaneWords = (own: OwnLane | undefined): string => {
    if (own === undefined) {
        return "`provider` and `model` are required; `providers` lists them.";
    }
    if (own.model === undefined) {
        return `Left out, \`provider\` is your own, \`${own.provider}\`; \`model\` is required. \`providers\` lists models.`;
    }
    const effort = own.effort === undefined ? "" : ` On it, a child thinks as hard as you, \`${own.effort}\`, unless you name an \`effort\`.`;
    return `Left out, \`provider\` and \`model\` are your own, \`${own.provider}\` and \`${own.model}\`. \`providers\` lists other models.${effort}`;
};
const spawnWords = (own: OwnLane | undefined): string =>
    `Start a subagent in its own conversation and a worktree cut from the current work. It continues after this turn ends. Finished work enters this checkout automatically unless a conflict or review setting holds it for merge. Returns an id immediately; its report or question wakes this conversation if the turn has ended. ${
        CHILD_BRIEF_WORDS
    } ${ownLaneWords(own)}`;

/* A TASK IN ANOTHER SANDBOX is a spawn that names where: the same id, report and verbs, with everything else the other
   side's to decide, so `to` goes with the task and its name alone. */
const TO_FIELD = z
    .string()
    .min(1)
    .nullish()
    .describe(
        "Run it in another sandbox instead: a contact's name, address or id, or a sandbox of the person this conversation serves. Takes only `prompt` and `description` beside it. " +
            "It works and lands there, under that sandbox's rules and allowance; its closing report comes back as outside content. An `open` answer is a card asking the person first: nothing was sent.",
    );
const HAND_OVER_FIELDS: ReadonlySet<string> = new Set(["to", "prompt", "description"]);

const handOver = (to: string, args: Readonly<Record<string, unknown>>): MoveOrRefusal => {
    const beyond = Object.keys(args).filter((field) => !HAND_OVER_FIELDS.has(field) && args[field] !== undefined && args[field] !== null);
    return beyond.length > 0
        ? { refused: `Nothing was started: with \`to\`, the other sandbox decides how the task runs, so leave out ${beyond.map((field) => `\`${field}\``).join(", ")}.` }
        : { name: "delegate", args: { to, task: args["prompt"], ...opt("description", args["description"] ?? undefined) } };
};
type MoveOrRefusal = { readonly name: string; readonly args: Readonly<Record<string, unknown>> } | { readonly refused: string };

const spawnTool = (moves: Moves, lane: OwnLane | undefined): ServerTool => {
    const run = async (args: { readonly to?: string | null | undefined } & Readonly<Record<string, unknown>>, extra: ToolExtra): Promise<ToolResult> => {
        const { to, ...own } = args;
        if (to === undefined || to === null) {
            return made(moves, "spawn", own, extra);
        }
        const asked = handOver(to, args);
        return "refused" in asked ? answer({ ok: false, message: asked.refused }) : made(moves, asked.name, asked.args, extra);
    };
    // Commits a provider's allowance to a new agent, here or there, and nothing later gives it back. A turn that may not
    // hand work on (another conversation spawned it) is not told of `to`.
    return moves.offers("delegate")
        ? served("spawn", spawnWords(lane), { ...SPAWN_FIELDS, to: TO_FIELD }, "destructive", run)
        : served("spawn", spawnWords(lane), SPAWN_FIELDS, "destructive", run);
};

const RUN_WAIT_WORDS =
    " A fan-out's run id, alone, waits for that run to end and answers its phase, calls, log and result; `timeoutSeconds: 0` answers where it stands now.";

// How a run's answer reads in a wait's words: what ended the wait, and what the run is.
const RUN_OUTCOMES: Readonly<Record<string, string>> = { ended: "finished", timeout: "timeout", message: "message", aborted: "aborted" };
const RunAnswerSchema = z.looseObject({ ok: z.boolean().optional(), message: z.string().optional(), state: z.string().optional(), waitOutcome: z.string().optional(), result: ResultValueSchema.optional() });
const TextResultSchema = z.object({ content: z.tuple([z.object({ type: z.literal("text"), text: z.string() })], z.unknown()) });

// A run's own answer in a wait's words. Its result is bounded here, as a report is, since no hook cuts a wait's answer
// after it (guard/mcp-output.ts cleanMcpResult), as one cut a run's under its status tool's name.
const asWait = (result: ToolResult, deps: SubagentMoveDeps): ToolResult => {
    const said = TextResultSchema.safeParse(result);
    const run = said.success ? parseJsonWith(said.data.content[0].text, RunAnswerSchema) : undefined;
    if (run === undefined) {
        return result;
    }
    const { waitOutcome, ...rest } = run;
    if (rest.ok === false) {
        const { ok: _ok, message, ...more } = rest;
        // A parent out of reach names its own outcome; anything else is a run this conversation has none of.
        return { ...result, content: [{ type: "text", text: JSON.stringify({ outcome: "unknown-target", ...more, note: message }) }, ...result.content.slice(1)] };
    }
    const outcome = RUN_OUTCOMES[waitOutcome ?? ""] ?? (run.state === "running" ? "running" : "finished");
    const returned =
        rest.result === undefined
            ? undefined
            : fitRunResult(
                  rest.result,
                  { logsDir: deps.logsDir ?? join(HISTORY_ROOT, "logs"), conversationId: deps.conversationId },
                  reportBoundOf(deps.conversationId),
                  deps.resultChars,
              );
    return { ...result, content: [{ type: "text", text: JSON.stringify({ outcome, ...rest, ...opt("result", returned) }) }, ...result.content.slice(1)] };
};

const RUN_AMONG_TARGETS = "A fan-out's run id is waited on by itself, as `target`: its end also wakes this conversation. Leave it out of `targets`.";

const waitServed = (moves: Moves, deps: SubagentMoveDeps): ServerTool => {
    const runs = moves.offers("fanout_status");
    // Moves only which endings this conversation was told, marked as a wait settles, so parallel waits never share one.
    return served("wait", runs ? WAIT_WORDS + RUN_WAIT_WORDS : WAIT_WORDS, WAIT_FIELDS, "read", async (args, extra) => {
        const run = [args.target, ...(args.targets ?? [])].find((name) => name !== undefined && isRunId(name));
        if (!runs || run === undefined) {
            return made(moves, "wait", args, extra);
        }
        return (args.targets?.length ?? 0) > 1 ? answer({ outcome: "refused", note: RUN_AMONG_TARGETS }) : asWait(await made(moves, "wait", args, extra), deps);
    });
};

const SEND_WORDS =
    "Say something to a subagent of yours, to another conversation of this sandbox, or to a contact. A working subagent gets the message mid-turn where its " +
    "runtime takes one; a finished one runs a follow-up turn in its own session, so refinement costs a message rather than a " +
    "fresh agent. Another conversation reads it as a peer's words, in its running turn or one it opens; a contact, as a message " +
    "to that sandbox, whose reply comes back as one. A message the owner must allow returns at once and goes when they do. `provider` and `model` move a finished, " +
    "failed or paused subagent there: it carries on in its own worktree from its own record, the way on for a child refused " +
    "on its provider, where a fresh spawn would start over.";

const SEND_FIELDS = {
    to: z.string().min(1).describe("A subagent's id, a conversation's handle (`agents find` searches), or a contact's name, address or id, `/` and a chat's id after it for one chat over there."),
    message: z.string().min(1).describe("What to tell it, self-contained."),
    provider: AgentProviderSchema.optional().describe("Move the subagent to this provider for this turn; needs `model`."),
    model: z.string().min(1).optional().describe("The model on that provider; needs `provider`."),
    harness: AgentHarnessSchema.optional().describe(SPAWN_HARNESS_WORDS),
    effort: z.string().optional().describe("How hard it should think there, where that provider offers a choice."),
};

const ANSWER_WORDS =
    "Answer a QUESTION a subagent you spawned is parked on (wait reports blocked and carries the question). " +
    "Pass one entry per question: its own text, and your picks as chosen option labels or your own words. " +
    "Only questions: a permission hold or a plan approval is the owner's consent to give, and this tool " +
    "refuses those.";

const ANSWER_FIELDS = {
    ...CHILD_FIELD,
    // Never z.record: the SDK's JSON-schema converter throws on one, emptying this server's tools/list.
    answers: z
        .array(
            z.object({
                question: z.string().min(1).describe("The question's own text."),
                picks: z.array(z.string()).describe("The chosen option labels, or your own words."),
            }),
        )
        .describe("Your picks, one entry per question."),
};

/* A STOP THAT TAKES EVERY ID A JOB IS NAMED BY. A foreground call that runs past its time is filed as a job under the
   sandbox's own id, the only one it has, and that id is what `wait` and every note about the job name. The CLI's TaskStop
   cannot take it: its validateInput looks the id up in the CLI's own task list and answers "No task found with ID" before
   any PreToolUse hook runs (Claude Code 0.3.310), so the hook agent-terminals.ts kept for exactly this never fired, and
   about 55 stops a week failed and left the command running (170 from 10-02 to 10-26). This takes the CLI's id too, so
   one tool stops any background command whichever id the agent holds. */
const STOP_COMMAND_WORDS =
    "a background command of yours (run_in_background, or a Bash call that outlived its window) by the ID `wait` " +
    "and its notes name it by, which TaskStop does not know, or the one its Bash call returned: ended with everything " +
    "it started, and answered with its exit code and output tail";
const STOP_CHILD_WORDS =
    "a subagent by its id, or `all` of them, with their descendants: running, pending and paused turns stop, their work stays on their branches, their background jobs and watches stay, and they stay " +
    "stopped until a message arrives (an owner's pending approval card cannot be withdrawn)";
const STOP_RUN_WORDS =
    "a fan-out by its run id: its script and its working subagents stop, their work stays, and `resume` with that id later keeps every call it finished";

const stopTool = (moves: Moves, deps: SubagentMoveDeps): ServerTool => {
    const children = moves.offers("cancel");
    const kinds = [STOP_COMMAND_WORDS, ...(children ? [STOP_CHILD_WORDS] : []), ...(moves.offers("fanout_stop") ? [STOP_RUN_WORDS] : [])];
    const words = kinds.length === 1 ? `Stop ${kinds[0]}.` : `Stop work you started, whatever it is. ${kinds.map((kind) => `${kind.charAt(0).toUpperCase()}${kind.slice(1)}.`).join(" ")}`;
    const isCommand = (id: string): boolean => deps.conversationId !== undefined && backgroundJobOf(deps.conversations, deps.conversationId, id) !== undefined;
    return served(
        "stop",
        words,
        { target: z.string().min(1).describe(children ? "The command's ID, the subagent's id, `all`, or the fan-out's run id." : "The background command's ID, as `wait` or the note about it named it") },
        // Ends work in flight, and nothing gives it back.
        "destructive",
        async ({ target }, extra) => (children && !isCommand(target) ? made(moves, "cancel", { child: target }, extra) : made(moves, "stop", { target }, extra)),
    );
};

const KEEP_WORDS =
    "Keep a background command running after this turn ends. Other commands stop at turn end. A kept command does not wake the conversation when it exits; the owner can stop it from chat or Preview.";

const MERGE_WORDS =
    "Bring a subagent’s held work into this checkout, with conflict markers where it clashes. Work is held after conflicts, cancellation or when the parent reviews before merging; otherwise it lands automatically. `wait` reports the landing state.";
const ALREADY_IN_WORDS =
    "Its work is in your checkout already, brought in by hand (a patch, a port): records that and writes nothing. Its card files as landed and its branch keeps every commit. Not for work you keep back on purpose, which stays held.";

const RESULT_WORDS =
    "Submit the structured result requested by the parent. `value` must match its schema; invalid values are refused. A later call replaces the stored result.";

// The moves on children as tools, where this turn may supervise any.
const childTools = (moves: Moves, deps: SubagentWaitDeps): ServerTool[] => [
    served("providers", PROVIDERS_WORDS, {}, "read", async (_args, extra) => made(moves, "providers", {}, extra)),
    spawnTool(moves, deps.lane),
    served("send", SEND_WORDS, SEND_FIELDS, "write", async ({ to, ...rest }, extra) => made(moves, "send", { child: to, ...rest }, extra)),
    served("answer", ANSWER_WORDS, ANSWER_FIELDS, "write", async (args, extra) => made(moves, "answer", args, extra)),
    served(
        "merge",
        MERGE_WORDS,
        { ...CHILD_FIELD, alreadyIn: z.boolean().optional().describe(ALREADY_IN_WORDS) },
        "write",
        async ({ child, alreadyIn }, extra) => made(moves, alreadyIn === true ? "settle" : "merge", { child }, extra),
    ),
];

// A move whose tool is itself under its own words: a fan-out's start, which its own module describes.
const FANOUT = "fanout";

/** Every tool of the server, over the moves of this turn. */
const servedTools = (tools: readonly ServerTool[], deps: SubagentWaitDeps): ServerTool[] => {
    const moves = movesOf(tools);
    const { result } = deps;
    return [
        ...(moves.offers("spawn") ? childTools(moves, deps) : []),
        waitServed(moves, deps),
        ...(result === undefined ? [] : [served("result", RESULT_WORDS, { value: resultValidator(result.schema) }, "write", async (args, extra) => made(moves, "result", args, extra))]),
        ...tools.filter((tool) => tool.name === FANOUT),
        served(
            "keep",
            KEEP_WORDS,
            {
                target: z.string().min(1).describe("The background command's ID, as its Bash call returned it"),
                reason: z.string().min(1).max(200).describe('What the person gets, e.g. "dev server for you at http://localhost:5173"'),
            },
            // Changes what the turn's ending does with the job, and nothing else.
            "write",
            async (args, extra) => made(moves, "keep", args, extra),
        ),
        stopTool(moves, deps),
    ];
};

export const subagentWaitServer = (deps: SubagentWaitDeps, route: MovesRoute = (moves) => moves): McpSdkServerConfigWithInstance =>
    sdk().createSdkMcpServer({
        name: "subagents",
        // In the prompt, not behind tool search, at least `spawn` and `wait`: a supervising parent reaches for them
        // mid-flight. `route` lets the mount hand some moves elsewhere (a runner's to its parent, parent-forward.ts).
        ...loadedTools(
            "subagents",
            servedTools(
                route(subagentMoves(deps), (signal, appearMs) => waitMove({ ...deps, signal, ...opt("appearMs", appearMs) })),
                deps,
            ),
            deps.loading,
        ),
    });
