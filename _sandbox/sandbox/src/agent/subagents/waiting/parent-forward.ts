import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import type { RunnerSubagentResult } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { Logger } from "pino";
import { z } from "zod";
import { parseJsonWith } from "@intentic/base/json";
import type { ConversationActors } from "../../../conversations/actor/conversation-actors.js";
import type { ParentSubagentCall, ToolArgs } from "../../../runners/fleet/parent-subagents.js";
import { ROSTER, subagentRunning } from "../../../conversations/actor/subagent-roster.js";
import { backgroundJobOf, runningJobsOf } from "../../tools/jobs/background-jobs.js";
import type { MovesRoute, ServerTool, ToolExtra, ToolResult, WaitOn } from "./moves.js";
import { fitWaitAnswer, reportBoundOf } from "./report-bound.js";
import { childNamed } from "./wait-targets.js";
import { RECEIPTED_TOOLS } from "../retries/call-receipts.js";
import { payloadHash, toJson } from "../retries/mutation-receipts.js";
import { WAIT_MAX_S, waitSeconds } from "./wait-tool.js";
import { WORDS_SAID, wordsSaid } from "./work-wait.js";
import { opt } from "../../../opt.js";
import { type SenderTurnRead, senderTaintOf } from "../../../conversations/recall/fleet-message.js";

// WHERE A MOVE RUNS, for whoever makes it: the agent's tools and the shell's commands alike (moves.ts). A runner's turn
// hands the moves on children to its parent (runners/fleet/parent-subagents.ts has the call, and says why); this wraps the
// table so each of those goes there, and the rest stays on the runner.

/**
 * The moves the parent runs for a conversation it placed here; every other one runs on the runner. `result` is a spawned
 * child's: the parent files the value on its record of the child, where the end of the turn reads it. `list` and `spent`
 * are the shell's own (shell-moves.ts); a parent from before 2026-12-28 has neither, and they are served here.
 */
export const PARENT_RUN_MOVES: ReadonlySet<string> = new Set([
    "providers",
    "spawn",
    "delegate",
    "send",
    "cancel",
    "answer",
    "merge",
    "settle",
    "wait",
    "fanout",
    "fanout_status",
    "fanout_stop",
    "result",
    "list",
    "spent",
]);

// How long past a call's own wait the parent is given to answer before the link is called dropped.
const ANSWER_MARGIN_MS = 60_000;
// A call that does not wait (a spawn's placement and admission, a send that moves a child) is answered well within this.
const PLAIN_CALL_MS = 300_000;

const NumberField = z.object({ timeoutSeconds: z.number().optional(), waitSeconds: z.number().optional() });

/** How long the parent is given to answer this call: the call's own wait, clamped as the tool clamps it, and a margin. */
export const callDeadlineMs = (tool: string, args: ToolArgs): number => {
    const asked = NumberField.safeParse(args);
    const fields = asked.success ? asked.data : {};
    if (tool === "wait") {
        return waitSeconds(fields.timeoutSeconds) * 1000 + ANSWER_MARGIN_MS;
    }
    if (tool === "fanout_status") {
        // Its ceiling is the wait's (script-run-tools.ts).
        return Math.min(Math.max(0, fields.waitSeconds ?? 0), WAIT_MAX_S) * 1000 + ANSWER_MARGIN_MS;
    }
    return PLAIN_CALL_MS;
};

// What the forwarding itself answers, in the wait tool's and the supervision tools' own shape.
interface ForwardAnswer {
    readonly ok?: false;
    readonly outcome: "message" | "unreachable" | "aborted";
    readonly note?: string;
    readonly message?: string;
}
const text = (payload: ForwardAnswer): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(payload) }] });

export interface ParentSubagentsDeps {
    readonly conversationId: string;
    readonly call: ParentSubagentCall;
    // This runner's own holdings: the commands and in-process subagents the conversation runs here, and steering.
    readonly conversations: Pick<ConversationActors, "holdings">;
    // The turn's taint as read here, where it runs: what a message of its to another conversation is judged by there.
    readonly senderTurn?: SenderTurnRead | undefined;
    readonly signal: AbortSignal;
    // Where a report too long to hand over whole is kept, on this runner, so the turn can retrieve the rest; left out, a
    // report is handed over whole, to a caller that has no such ceiling (the shell).
    readonly logsDir?: string | undefined;
    // The turn's own tree here, which a fan-out's `scriptPath` names a file in.
    readonly cwd: string;
    readonly logger: Pick<Logger, "warn">;
    // The conversations already told their parent is too old for the door, so each is told once.
    readonly toldOld: Set<string>;
    // The receipted calls a dropped link or a stopped turn cut off, by conversation, tool and payload: the id a retry of
    // the same ask goes out under, so the parent answers it with what the first did (call-receipts.ts). Absent, this
    // runner's own for its life.
    readonly cutOff?: Map<string, CutOffCall>;
}

/* A RETRY OF A CUT-OFF CALL IS THE SAME CALL (2026-11-24). A spawn whose answer a dropped link lost may still have started
   its child at the parent, and the model's retry is a new tool call with a new id. The call's id is kept here once the
   link cuts it off, keyed by what it asked, and a call asking exactly that again within the half hour goes out under it,
   which the parent answers from its receipt instead of acting twice. Any answer from the parent ends it. */
export interface CutOffCall {
    readonly callId: string;
    readonly at: number;
}
const CUT_OFF_KEPT_MS = 30 * 60_000;
const CUT_OFF_MOST = 200;
const CUT_OFF = new Map<string, CutOffCall>();

// A receipted call as it goes out: its id, and its key among the cut-off calls.
interface ForwardedCall {
    readonly callId: string;
    readonly key: string;
}

const ToolUseMetaSchema = z.looseObject({ _meta: z.looseObject({ "claudecode/toolUseId": z.string().min(1) }) });

// The id a receipted call goes out under: a cut-off call's own where this asks the same, else the runtime's id for the
// tool call (Claude Code's), else a fresh one; and its key among the cut-off calls.
const callIdFor = (deps: ParentSubagentsDeps, tool: string, args: ToolArgs, extra: ToolExtra): ForwardedCall => {
    const cutOff = deps.cutOff ?? CUT_OFF;
    const key = `${deps.conversationId}\u0000${tool}\u0000${payloadHash(toJson(args))}`;
    const earlier = cutOff.get(key);
    if (earlier !== undefined && Date.now() - earlier.at <= CUT_OFF_KEPT_MS) {
        return { callId: earlier.callId, key };
    }
    const meta = ToolUseMetaSchema.safeParse(extra);
    return { callId: meta.success ? meta.data["_meta"]["claudecode/toolUseId"] : randomUUID(), key };
};

// After the parent's answer: a call cut off is kept for its retry, one answered is done with.
const noteCutOff = (deps: ParentSubagentsDeps, call: ForwardedCall, cut: boolean): void => {
    const cutOff = deps.cutOff ?? CUT_OFF;
    cutOff.delete(call.key);
    if (!cut) {
        return;
    }
    const now = Date.now();
    for (const [key, kept] of cutOff) {
        if (now - kept.at > CUT_OFF_KEPT_MS || cutOff.size >= CUT_OFF_MOST) {
            cutOff.delete(key);
        }
    }
    cutOff.set(call.key, { callId: call.callId, at: now });
};

const WaitArgsSchema = z.object({ target: z.string().optional(), targets: z.array(z.string()).optional() });

// A wait's answer: its JSON, and the outcome it names (undefined where it names none).
const ReportedSchema = z.looseObject({ outcome: z.string().optional() });
const TextBlockSchema = z.object({ type: z.literal("text"), text: z.string() });
const saidIn = (block: RunnerSubagentResult["content"][number] | undefined): { readonly json: string; readonly outcome: string | undefined } | undefined => {
    const read = TextBlockSchema.safeParse(block);
    const said = read.success ? parseJsonWith(read.data.text, ReportedSchema) : undefined;
    return read.success && said !== undefined ? { json: read.data.text, outcome: said.outcome } : undefined;
};

// A wait's answer as relayed, with the outcome it names.
interface Bounded {
    readonly result: ToolResult;
    readonly outcome: string | undefined;
}

// The moves whose answer carries reports or a run's result, however long.
const WAITS: ReadonlySet<string> = new Set(["wait", "fanout_status"]);

// The parent hands each report over whole: bounded here, where the rest is kept for this turn to retrieve.
const boundedHere = (deps: ParentSubagentsDeps, result: RunnerSubagentResult): Bounded => {
    // SAFETY: the door relays the parent's tool result, content blocks the SDK's own tools produced.
    const relayed = result as ToolResult;
    const said = saidIn(result.content[0]);
    if (said === undefined || deps.logsDir === undefined) {
        return { result: relayed, outcome: said?.outcome };
    }
    const fitted = fitWaitAnswer(said.json, { logsDir: deps.logsDir, conversationId: deps.conversationId }, reportBoundOf(deps.conversationId));
    return { result: { ...relayed, content: [{ type: "text", text: fitted }, ...relayed.content.slice(1)] }, outcome: said.outcome };
};

const ScriptArgsSchema = z.looseObject({ script: z.string().optional(), scriptPath: z.string().optional() });

// A fan-out named by a file in this turn's tree: read here, since the parent's copy of the tree lags this turn's edits.
const withScriptRead = async (cwd: string, args: ToolArgs): Promise<ToolArgs> => {
    const asked = ScriptArgsSchema.safeParse(args);
    if (!asked.success || asked.data.script !== undefined || asked.data.scriptPath === undefined) {
        return args;
    }
    const { scriptPath, ...rest } = asked.data;
    try {
        const [real, root] = await Promise.all([realpath(resolve(cwd, scriptPath)), realpath(cwd)]);
        if (real !== root && !real.startsWith(`${root}${sep}`)) {
            return args;
        }
        return { ...rest, script: await readFile(real, "utf8") };
    } catch {
        // a file that cannot be read here goes as named, and the parent's refusal says why
        return args;
    }
};

const OLD_PARENT =
    "This conversation runs on a runner, and the sandbox it runs for is too old to supervise subagents for it, so this ran on " +
    "the runner: subagents started here live on the runner, off the board the person watches, and land from there.";

// A retry with the same arguments goes out as the same call (callIdFor), which a parent of this build answers once.
const RETRY_SAME =
    ", with exactly the same arguments: it goes out as this same call, so what the sandbox already did with it is answered rather than done twice (a sandbox older than this runner does not know that, so check with wait before spawning the same task again)";

const unreachable = (tool: string, message: string): ToolResult =>
    text({
        ok: false,
        outcome: "unreachable",
        message:
            `This conversation runs on a runner, and its subagents belong to the sandbox it runs for, which did not answer ` +
            `this \`${tool}\` (${message}). Nothing was done here in its place. Call it again once that sandbox is back${RECEIPTED_TOOLS.has(tool) ? RETRY_SAME : ""}.`,
    });

// What the parent made of a call: a result to hand over, a sign the call is the runner's own to serve, or an answer the
// forwarding gives itself (words heard, a parent out of reach, a stopped turn).
type ParentReply =
    | { readonly kind: "result"; readonly result: ToolResult; readonly outcome: string | undefined }
    | { readonly kind: "here"; readonly old: boolean }
    | { readonly kind: "said"; readonly result: ToolResult; readonly unreachable?: true };

// How long a single wait HTTP round-trip to the parent may stay parked: below Cloudflare's ~100 s origin timeout
// (524) so long waits against an older parent (or through an edge proxy that buffers whitespace beats) never drop the
// wait, looping cleanly until the caller's own deadline expires or work moves.
const WAIT_SLICE_S = 50;

// The remaining budget of a chunked wait, clamped to [1, WAIT_SLICE_S] seconds; undefined when the caller's deadline
// has already elapsed.
const remainingSliceS = (deadlineAt: number, now: number): number | undefined => {
    const leftMs = deadlineAt - now;
    if (leftMs <= 0) {
        return undefined;
    }
    return Math.min(WAIT_SLICE_S, Math.max(1, Math.ceil(leftMs / 1000)));
};

const askParentOnce = async (
    deps: ParentSubagentsDeps,
    tool: string,
    sent: ToolArgs,
    signal: AbortSignal,
    call?: ForwardedCall,
): Promise<ParentReply> => {
    const listening = new AbortController();
    const both = AbortSignal.any([signal, listening.signal]);
    // Words said into this turn reach it here, never at the parent: a wait hands the turn back for them as it would locally.
    const heard = tool === "wait" ? wordsSaid(deps.conversations, deps.conversationId, both).then(() => ({ kind: "heard" as const })) : new Promise<never>(() => undefined);
    const options = {
        timeoutMs: callDeadlineMs(tool, sent),
        signal: both,
        ...opt("callId", call?.callId),
        ...opt("senderTurn", tool === "send" ? deps.senderTurn?.(deps.conversationId) : undefined),
    };
    const answer = await Promise.race([deps.call(tool, sent, deps.conversationId, options), heard]);
    listening.abort();
    if (call !== undefined && answer.kind !== "heard") {
        noteCutOff(deps, call, answer.kind === "unreachable" || answer.kind === "aborted");
    }
    switch (answer.kind) {
        case "heard":
            return { kind: "said", result: text({ outcome: "message", note: WORDS_SAID }) };
        case "answered":
            if (!WAITS.has(tool)) {
                // SAFETY: the door relays the parent's tool result, content blocks the SDK's own tools produced.
                return { kind: "result", result: answer.result as ToolResult, outcome: undefined };
            }
            return { kind: "result", ...boundedHere(deps, answer.result) };
        case "not-placed":
            return { kind: "here", old: false };
        case "no-door":
            deps.logger.warn(
                { conversationId: deps.conversationId, tool, status: answer.status },
                "runner: the parent does not run subagent tools for runners (an older build) or refused this runner's token, so this ran here",
            );
            return { kind: "here", old: true };
        case "unreachable":
            return { kind: "said", result: unreachable(tool, answer.message), unreachable: true };
        case "aborted":
            return { kind: "said", result: text({ outcome: "aborted" }) };
    }
};

// One call asked of the parent, its words-heard race and its fallbacks read; `signal` ends it. Long waits (> WAIT_SLICE_S)
// are chunked into <= 50 s parent requests so edge proxies (Cloudflare 524 at 100 s) never sever a long wait.
const askParent = async (
    deps: ParentSubagentsDeps,
    tool: string,
    args: ToolArgs,
    signal: AbortSignal,
    call?: ForwardedCall,
): Promise<ParentReply> => {
    const sent = tool === "fanout" ? await withScriptRead(deps.cwd, args) : args;
    if (tool !== "wait") {
        return askParentOnce(deps, tool, sent, signal, call);
    }
    const asked = NumberField.safeParse(sent);
    const totalS = waitSeconds(asked.success ? asked.data.timeoutSeconds : undefined);
    if (totalS <= WAIT_SLICE_S) {
        return askParentOnce(deps, tool, sent, signal, call);
    }
    const deadlineAt = Date.now() + totalS * 1000;
    for (;;) {
        const sliceS = remainingSliceS(deadlineAt, Date.now());
        if (sliceS === undefined) {
            return askParentOnce(deps, tool, { ...sent, timeoutSeconds: 5 }, signal, call);
        }
        const reply = await askParentOnce(deps, tool, { ...sent, timeoutSeconds: sliceS }, signal, call);
        // Stop on any non-timeout outcome (finished, blocked, message, unknown-target, unreachable, aborted, fallback)
        // or once the caller's full deadline has been reached.
        if (reply.kind !== "result" || reply.outcome !== "timeout" || Date.now() >= deadlineAt - 1000 || signal.aborted) {
            return reply;
        }
    }
};

// A result served here because the parent is too old for the door, told so once per conversation.
const toldOnce = (deps: ParentSubagentsDeps, result: ToolResult): ToolResult => {
    if (deps.toldOld.has(deps.conversationId)) {
        return result;
    }
    deps.toldOld.add(deps.conversationId);
    return { ...result, content: [...result.content, { type: "text", text: OLD_PARENT }] };
};

// The parent's answer to a call, or this runner's where the parent says it is not one of its; `here` serves it here.
const answeredOr = async (deps: ParentSubagentsDeps, reply: ParentReply, here: () => Promise<ToolResult>): Promise<ToolResult> => {
    if (reply.kind !== "here") {
        return reply.result;
    }
    const result = await here();
    return reply.old ? toldOnce(deps, result) : result;
};

// A wait the parent is asked first. Nothing of the parent's to wait on: "any" then reads the commands this turn runs
// here, as a local wait does. A name the parent does not know had its seconds to appear there, so here it is only looked
// up: given as long again, every such wait on a runner took ten seconds, not five (2026-12-28).
const waitThereFirst = async (deps: ParentSubagentsDeps, args: ToolArgs, extra: ToolExtra, here: () => Promise<ToolResult>, waitOn: WaitOn): Promise<ToolResult> => {
    const reply = await askParent(deps, "wait", args, deps.signal);
    return reply.kind === "result" && reply.outcome === "unknown-target" ? waitOn(deps.signal, 0).handler(args, extra) : answeredOr(deps, reply, here);
};

// Work this turn runs here: a background command, or an in-process subagent or a child this runner spawned itself.
const ranHere = (deps: ParentSubagentsDeps, name: string): boolean =>
    backgroundJobOf(deps.conversations, deps.conversationId, name) !== undefined || childNamed(deps.conversations, deps.conversationId, name) !== undefined;

// What of this turn's still runs here for a wait on "any" (children and commands) or "all" (children only), by id.
const liveHere = (deps: ParentSubagentsDeps, name: "any" | "all"): readonly string[] => [
    ...deps.conversations
        .holdings(ROSTER)
        .of(deps.conversationId)
        .filter(subagentRunning)
        .map((record) => record.id),
    ...(name === "any" ? runningJobsOf(deps.conversations, deps.conversationId).map((job) => job.id) : []),
];

const PARENT_SILENT =
    "The sandbox this conversation runs for did not answer, so its subagents were not waited on: this answer is about the work running here only.";

// A wait on work on both machines: the runner's half here and the parent's there, whichever moves first answering, the
// other then stopped. A half that has nothing to wait on (or a parent that cannot be asked) leaves the answer to the other.
// `local` is one wait, or several raced (a wait on "any": each thing running here waited on by itself, since a local
// "any" stops counting commands once no child is left here, and the parent's children are still running).
const raceWait = async (
    deps: ParentSubagentsDeps,
    waitOn: WaitOn,
    extra: ToolExtra,
    local: ToolArgs | readonly ToolArgs[],
    remote: ToolArgs,
): Promise<ToolResult> => {
    const stop = new AbortController();
    const signal = AbortSignal.any([deps.signal, stop.signal]);
    const waits = (Array.isArray(local) ? local : [local]).map((args: ToolArgs) => waitOn(signal).handler(args, extra));
    const here = Promise.race(waits).then((result) => ({ side: "here" as const, result, outcome: saidIn(result.content[0])?.outcome }));
    const there = askParent(deps, "wait", remote, signal).then((reply) => ({ side: "parent" as const, reply }));
    const first = await Promise.race([here, there]);
    if (first.side === "here" && first.outcome !== "unknown-target") {
        stop.abort();
        return first.result;
    }
    if (first.side === "parent" && ((first.reply.kind === "result" && first.reply.outcome !== "unknown-target") || (first.reply.kind === "said" && first.reply.unreachable !== true))) {
        stop.abort();
        return first.reply.result;
    }
    // One half had nothing to wait on, or the parent is out of reach or not asked: the other half answers.
    if (first.side === "here") {
        const { reply } = await there;
        return reply.kind === "here" ? first.result : reply.result;
    }
    const mine = await here;
    const reply = first.reply;
    if (reply.kind === "here") {
        return reply.old ? toldOnce(deps, mine.result) : mine.result;
    }
    return reply.kind === "said" ? { ...mine.result, content: [...mine.result.content, { type: "text", text: PARENT_SILENT }] } : mine.result;
};

// A wait: on work running here, here; on the parent's children, at the parent; on both, raced (raceWait).
const forwardedWait =
    (deps: ParentSubagentsDeps, tool: ServerTool, waitOn: WaitOn): ServerTool["handler"] =>
    async (args, extra) => {
        const here = (): Promise<ToolResult> => tool.handler(args, extra);
        const asked = WaitArgsSchema.safeParse(args);
        const { target, targets } = asked.success ? asked.data : {};
        if (targets === undefined && (target === "any" || target === "all")) {
            const live = liveHere(deps, target);
            if (live.length === 0) {
                return waitThereFirst(deps, args, extra, here, waitOn);
            }
            const { target: _any, ...rest } = args;
            const local = target === "any" ? live.map((id) => ({ ...rest, target: id })) : args;
            return raceWait(deps, waitOn, extra, local, args);
        }
        const names = targets ?? (target === undefined ? [] : [target]);
        const local = names.filter((name) => ranHere(deps, name));
        const remote = names.filter((name) => !ranHere(deps, name));
        // Naming nothing is answered here, as a local wait answers it.
        if (remote.length === 0) {
            return here();
        }
        if (local.length === 0) {
            return waitThereFirst(deps, args, extra, here, waitOn);
        }
        const { target: _one, ...rest } = args;
        return raceWait(deps, waitOn, extra, { ...rest, targets: local }, { ...rest, targets: remote });
    };

const ChildArgSchema = z.object({ child: z.string() });

// One tool of the server, run by the parent for this conversation, and here where the parent says it is not one of its,
// or where it names a child this runner holds itself (one spawned here while the parent was too old for the door).
const forwarded = (deps: ParentSubagentsDeps, tool: ServerTool): ServerTool["handler"] => async (args, extra) => {
    const here = (): Promise<ToolResult> => tool.handler(args, extra);
    const child = ChildArgSchema.safeParse(args);
    if (child.success && childNamed(deps.conversations, deps.conversationId, child.data.child) !== undefined) {
        return here();
    }
    const reply = await askParent(deps, tool.name, args, deps.signal, RECEIPTED_TOOLS.has(tool.name) ? callIdFor(deps, tool.name, args, extra) : undefined);
    return answeredOr(deps, reply, here);
};

/** The moves with each the parent runs handed to it; the rest as they were. */
export const parentRoute =
    (deps: ParentSubagentsDeps): MovesRoute =>
    (moves, waitOn) =>
        moves.map((tool) => {
            if (!PARENT_RUN_MOVES.has(tool.name)) {
                return tool;
            }
            return { ...tool, handler: tool.name === "wait" ? forwardedWait(deps, tool, waitOn) : forwarded(deps, tool) };
        });

// Every conversation on this runner told its parent is too old, for this daemon's life.
const TOLD_OLD = new Set<string>();

export interface ParentSubagentsMount {
    readonly runnerParent?: { readonly current?: { readonly subagents?: ParentSubagentCall } };
    readonly conversations: ConversationActors;
    readonly logger: Pick<Logger, "warn">;
}

/**
 * Where a conversation's moves run: on a runner, its children's at the parent; anywhere else, all here. One answer for
 * the turn's tools and for its shell.
 */
export const movesRouteFor = (
    services: ParentSubagentsMount,
    turn: { readonly conversationId: string | undefined; readonly signal: AbortSignal; readonly logsDir?: string; readonly cwd: string },
): MovesRoute => {
    const call = services.runnerParent?.current?.subagents;
    if (call === undefined || turn.conversationId === undefined) {
        return (moves) => moves;
    }
    return parentRoute({
        conversationId: turn.conversationId,
        call,
        conversations: services.conversations,
        senderTurn: senderTaintOf(services),
        signal: turn.signal,
        logsDir: turn.logsDir,
        cwd: turn.cwd,
        logger: services.logger,
        toldOld: TOLD_OLD,
    });
};
