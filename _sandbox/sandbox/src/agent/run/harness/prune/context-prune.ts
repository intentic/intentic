import { cp } from "node:fs/promises";
import type {
    HookCallbackMatcher,
    HookEvent,
    HookInput,
    McpSdkServerConfigWithInstance,
    Options,
    SDKUserMessage,
    SyncHookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ContextPrune } from "@intentic/sandbox-contract/schemas/providers/usage";
import { toolAnnotations } from "@intentic/sandbox-contract/protocol/peer-mcp-server";
import { whenAborted } from "@intentic/base/async";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { sdk } from "../../../../engines/claude-sdk.js";
import type { ConversationActors } from "../../../../conversations/actor/conversation-actors.js";
import { turnRunOf } from "../../../../conversations/actor/conversation-holdings.js";
import { opt } from "../../../../opt.js";
import { type SteeringChannel, steeringRelay } from "../../../checkpoints/agent-steering.js";
import {
    measurePrune,
    PRUNE_ASK_FIELDS,
    PRUNE_TOOL,
    type PruneAsk,
    type PruneMeasure,
    writePrunedCopy,
} from "../../../providers/claude/claude-session-prune.js";
import type { AgentRequest } from "../../../providers/agent-request.js";
import { subagentInParentTree } from "../../../subagents/subagents.js";
import { carriedCostOf } from "../../carried-cost.js";
import { addPrunes } from "../../turn/turn-usage.js";
import { checklistSeedOf, taskStoreDir } from "../../task-store.js";
import { mergeHooks, namedHooks, timedHooks } from "../../hook-timing.js";
import { promptInput, streamSdk, type StreamSdkArgs } from "../claude-code-stream.js";

/* THE AGENT'S OWN CONTEXT PRUNE, borrowed from FreeHand (arXiv 2612.02442): the model may clear tool results it no longer
   needs from its own context, leaving a note of its own, and the turn goes on from a trimmed copy of its session.

   The model decides when and what (claude-session-prune.ts says what its selectors clear); nothing here decides on its
   own. A call is measured against the session as it stands and refused when it would clear nothing. Once its result is
   written, a PostToolUse hook ends the CLI's turn there (`continue: false`: terminal_reason `hook_stopped` and no further
   request, measured on the bundled CLI 2.1.337), the stream ends its leg at that result without closing the turn's
   input (claude-code-stream.ts `legEnds`), the copy is written beside the session by the limit hand-off's own machinery
   (claude-session-copy.ts), and the same turn goes on in a new CLI resuming it, opened by a note from the sandbox
   (`isSynthetic`, which the CLI records as meta and marks to the model as not the user's). The session id the stream
   then reports becomes the conversation's, so later turns resume the copy. If the API refuses the copy before taking a
   request from it, the turn goes on in the untrimmed session instead and the model is told, as FreeHand reverts a
   rejected edit. Steers reach whichever leg is running through one relay (agent-steering.ts steeringRelay). */

export const CONTEXT_SERVER = "context";

// Said to the model as the hook's reason, in the stop the CLI records at the call (a `hook_stopped_continuation` entry).
const STOP_REASON = "Context prune applied: this session goes on from a trimmed copy.";

const DESCRIPTION =
    "Clear tool results you no longer need from your own context, and leave a note of your own in their place. Name them " +
    "by tool, by the command or file they came from, by size, or by recency (everything older than your newest N results). " +
    "Each cleared result becomes a one-line stub saying you cleared it and where its full output is on disk, when it is; " +
    "its call stays, with long arguments cut to their first 600 characters, and everything you and the user wrote stays. " +
    "After this call the session restarts from the trimmed copy and the work goes on in this same turn: the next request " +
    "rebuilds the prompt cache once, and every request after it reads the smaller context. If the API refuses the trimmed " +
    "copy, you go on in the untrimmed session and are told so.";

const roughly = (tokens: number | undefined): string => {
    if (tokens === undefined) {
        return "an unmeasured size";
    }
    return tokens >= 1000 ? `${(tokens / 1000).toFixed(tokens >= 10_000 ? 0 : 1)}k` : String(tokens);
};

const measured = (measure: PruneMeasure): string => {
    const results = `${measure.cleared} tool result${measure.cleared === 1 ? "" : "s"}`;
    return measure.tokensBefore === undefined
        ? results
        : `${results}, context about ${roughly(measure.tokensBefore)} → ${roughly(measure.tokensAfter)} tokens`;
};

const answer = (body: string) => ({ content: [{ type: "text" as const, text: body }] });
const refusal = (body: string) => ({ content: [{ type: "text" as const, text: body }], isError: true });

// The frames a refused copy is told by: a request the API turned away for what it carried, not a limit, an outage or a
// credential, which would refuse the untrimmed session just the same (frames/error-frames.ts).
const refusesCopy = (event: AgentEvent): event is Extract<AgentEvent, { kind: "error" }> =>
    event.kind === "error" && (event.code === undefined || event.code === "request-refused");

// A frame that says the API took a request from the leg's session.
const ACCEPTED: ReadonlySet<AgentEvent["kind"]> = new Set(["prompt_cache", "delta", "thinking", "tool_call", "text_end"]);

const userMessage = (content: string, isSynthetic: boolean): SDKUserMessage => ({
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    ...opt("isSynthetic", isSynthetic ? true : undefined),
});

// What opens a leg after the first: the sandbox's own note, never the user's words, then whatever is steered in.
async function* legInput(first: SDKUserMessage, channel: SteeringChannel | undefined): AsyncGenerator<SDKUserMessage> {
    yield first;
    for await (const steer of channel?.steering ?? []) {
        yield userMessage(steer, false);
    }
}

const tookCopy = (measure: PruneMeasure): Partial<ContextPrune> => ({
    calls: 1,
    cleared: measure.cleared,
    ...opt("tokensBefore", measure.tokensBefore),
    ...opt("tokensAfter", measure.tokensAfter),
});

const deny = (reason: string): SyncHookJSONOutput => ({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
});

// A call armed by the tool and stopped at by the hook, waiting for its leg to end.
interface Armed {
    readonly ask: PruneAsk;
    readonly sessionId: string;
    callId?: string;
}

// The leg a turn runs next: the first, a trimmed copy, or a session resumed as it was with a note.
type Leg =
    | { readonly kind: "first" }
    | { readonly kind: "copy"; readonly copy: string; readonly origin: string; readonly measure: PruneMeasure }
    | { readonly kind: "resume"; readonly session: string; readonly note: string };

// How a leg ended: the session it ran in last, and why the API refused its copy, when it did.
interface LegEnd {
    readonly session: string | undefined;
    readonly refusal: string | undefined;
}

export type PruneLegArgs = Omit<StreamSdkArgs, "prompt" | "legEnds">;

export interface ContextPruneDeps {
    readonly sessionStore: string;
    readonly conversationId: string | undefined;
    readonly conversations: Pick<ConversationActors, "holdings">;
    // The turn's own signal: each later leg's CLI gets an abort controller of its own linked to it, since the SDK aborts
    // the one a query was given once that query closes.
    readonly signal: AbortSignal | undefined;
    // The stream a leg runs on; tests hand in their own.
    readonly stream?: (args: StreamSdkArgs) => AsyncIterable<AgentEvent>;
}

// One turn's prune: the tool, the hooks that stop the CLI at its call, and the legs runAgent streams in place of one
// streamSdk.
export class ContextPruneTurn {
    readonly server: McpSdkServerConfigWithInstance;
    readonly hooks = {
        PreToolUse: [{ matcher: PRUNE_TOOL, hooks: [async (input: HookInput) => this.beforeCall(input)] }],
        PostToolUse: [{ matcher: PRUNE_TOOL, hooks: [async (input: HookInput) => this.afterCall(input)] }],
    } satisfies Partial<Record<HookEvent, HookCallbackMatcher[]>>;
    // The session the newest call was made in, as its PreToolUse hook names it.
    private callSession: string | undefined;
    private armed: Armed | undefined;
    // Set by the PostToolUse hook that ended the CLI's turn at the call: the leg ends at that result.
    private stopping = false;
    // What the turn cleared since the last usage frame carried it.
    private unreported: ContextPrune | undefined;

    constructor(private readonly deps: ContextPruneDeps) {
        this.server = sdk().createSdkMcpServer({
            name: CONTEXT_SERVER,
            // Always loaded: a tool the model has to go looking for is one it does not know it has. Read-only to the
            // workspace, so plan mode and read-only roles keep it: what it changes is the session, not the world.
            alwaysLoad: true,
            tools: [sdk().tool("prune", DESCRIPTION, PRUNE_ASK_FIELDS, async (ask) => this.call(ask), { annotations: toolAnnotations("read") })],
        });
    }

    // The turn's frames, leg after leg. One reader of the turn's steering serves every leg, so a steer sent while one CLI
    // ends and the next starts waits for the next instead of going to the one that closed.
    async *legs(first: PruneLegArgs, prompt: string): AsyncGenerator<AgentEvent> {
        const relay = first.steering === undefined ? undefined : steeringRelay(first.steering);
        let leg: Leg = { kind: "first" };
        let session = first.options.resume;
        for (;;) {
            const end: LegEnd = yield* this.runLeg(first, leg, prompt, relay?.());
            session = end.session ?? session;
            const next: Leg | undefined = this.deps.signal?.aborted === true ? undefined : await this.nextLeg(leg, end.refusal, session);
            if (next === undefined) {
                if (this.unreported !== undefined) {
                    yield this.reported({ kind: "usage" });
                }
                return;
            }
            leg = next;
        }
    }

    private async *runLeg(first: PruneLegArgs, leg: Leg, prompt: string, channel: SteeringChannel | undefined): AsyncGenerator<AgentEvent, LegEnd> {
        const controller = leg.kind === "first" ? undefined : new AbortController();
        const unlink = whenAborted(controller === undefined ? undefined : this.deps.signal, () => controller?.abort());
        // Only a copy waits to be taken: every other leg's session is one the API already read.
        let accepted = leg.kind !== "copy";
        let session: string | undefined;
        let refused: string | undefined;
        try {
            const args = await this.legArgs(first, leg, prompt, channel, controller);
            for await (const event of (this.deps.stream ?? streamSdk)({ ...args, legEnds: () => this.stopping })) {
                session = event.kind === "session" ? event.sessionId : session;
                if (!accepted && refusesCopy(event)) {
                    refused = event.message;
                    continue;
                }
                if (!accepted && leg.kind === "copy" && ACCEPTED.has(event.kind)) {
                    accepted = true;
                    this.tally(tookCopy(leg.measure));
                }
                yield this.reported(event);
            }
        } catch (error) {
            if (accepted || this.deps.signal?.aborted === true) {
                throw error;
            }
            refused = errorMessage(error);
        } finally {
            channel?.close();
            unlink();
        }
        return { session, refusal: refused };
    }

    // After a leg: a refused copy goes back to the session it was made from; a leg the hook stopped goes on from the
    // copy its call asked for; any other leg was the turn's last.
    private async nextLeg(leg: Leg, refused: string | undefined, session: string | undefined): Promise<Leg | undefined> {
        if (leg.kind === "copy" && refused !== undefined) {
            this.tally({ calls: 1, fellBack: 1 });
            this.notice("The API refused the agent's pruned context, so it went on with its whole context.");
            const note = `Your context prune was not applied: the API refused the trimmed copy (${refused}). This session is your whole context again, as it stood at your context prune call; carry on.`;
            return { kind: "resume", session: leg.origin, note };
        }
        const call = this.armed;
        if (!this.stopping || call === undefined) {
            return undefined;
        }
        this.armed = undefined;
        this.stopping = false;
        return this.applied(call, session ?? call.sessionId);
    }

    // Writes the copy an armed call asked for and names the leg that goes on from it; a copy that cannot be written goes
    // on in the session as it was, saying so.
    private async applied(call: Armed, session: string): Promise<Leg> {
        const said = (measure: PruneMeasure): string => `Cleared ${measured(measure)}. Your note on this call stands in for what was cleared.`;
        let why: string;
        try {
            const copy = await writePrunedCopy(this.deps.sessionStore, session, call.ask, call.callId, said);
            if (copy !== undefined) {
                // The CLI keeps a session's checklist under its id, so the copy's starts as the original's stood; a session
                // with no checklist has no folder to copy.
                await cp(taskStoreDir(this.deps.sessionStore, session), taskStoreDir(this.deps.sessionStore, copy.sessionId), {
                    recursive: true,
                }).catch(undefinedIfMissing);
                this.notice(`The agent cleared ${measured(copy)} from its own context.`);
                return { kind: "copy", copy: copy.sessionId, origin: session, measure: copy };
            }
            why = "by the time it ran, nothing it named could be cleared";
        } catch (error) {
            why = `its copy could not be written (${errorMessage(error)})`;
        }
        this.tally({ calls: 1, fellBack: 1 });
        return { kind: "resume", session, note: `Your context prune was not applied: ${why}. Your context is as it was; carry on.` };
    }

    // A later leg resumes its session under a fresh controller and the posture the session is in now, its own cost and
    // checklist carried in, opened by the sandbox's note; the first runs as the turn planned it.
    private async legArgs(
        first: PruneLegArgs,
        leg: Leg,
        prompt: string,
        channel: SteeringChannel | undefined,
        controller: AbortController | undefined,
    ): Promise<StreamSdkArgs> {
        if (leg.kind === "first") {
            return { ...first, prompt: channel === undefined ? prompt : legInput(userMessage(prompt, false), channel) };
        }
        const resume = leg.kind === "copy" ? leg.copy : leg.session;
        const note =
            leg.kind === "copy"
                ? `Your context prune took effect: ${measured(leg.measure)}. This session goes on from the trimmed copy; carry on with the work.`
                : leg.note;
        const { resumeSessionAt: _cut, title: _title, ...options } = first.options;
        // With the servers the session has now, not the ones the turn started with: `devices`, once its loader added it
        // (devices-on-demand.ts), is listed in the session this leg resumes, and a CLI started without it would tell the
        // model the computers had disconnected.
        const mcpServers = first.session?.current()?.servers ?? options.mcpServers;
        const resumed: Options = {
            ...options,
            resume,
            permissionMode: first.posture.mode,
            ...opt("mcpServers", mcpServers),
            ...opt("abortController", controller),
        };
        const spec = { sessionId: resume, sessionStore: this.deps.sessionStore };
        return {
            ...first,
            options: resumed,
            prompt: legInput(userMessage(note, true), channel),
            // The swallowed-prompt recovery resends the turn's own words, which a later leg never opened with.
            redeliver: undefined,
            carriedCostUsd: await carriedCostOf(spec),
            checklistSeed: await checklistSeedOf(spec),
        };
    }

    // The tool: measured against the session as it stands, armed only when it would clear something.
    private async call(ask: PruneAsk) {
        const { conversationId, conversations, sessionStore } = this.deps;
        if (conversationId !== undefined && subagentInParentTree(conversations, conversationId)) {
            return refusal(
                "Nothing was cleared: a prune restarts this session's process, which would end the subagents still running in it. Prune once they have finished.",
            );
        }
        const session = this.callSession;
        let measure: PruneMeasure | undefined;
        try {
            measure = session === undefined ? undefined : await measurePrune(sessionStore, session, ask);
        } catch (error) {
            return refusal(`Nothing was cleared: this session's transcript could not be read (${errorMessage(error)}).`);
        }
        if (session === undefined || measure === undefined) {
            return refusal("Nothing was cleared: this session's transcript could not be found.");
        }
        if (measure.cleared === 0) {
            return refusal("Nothing was cleared: no tool result before this call matches, or each one that does is shorter than its stub would be.");
        }
        this.armed = { ask, sessionId: session };
        return answer(`Clearing ${measured(measure)}. The session restarts from the trimmed copy after this call, and this turn goes on.`);
    }

    // A subagent's context ends with its task, and the session a prune copies is the main one's.
    private beforeCall(input: HookInput): SyncHookJSONOutput {
        if (input.agent_id !== undefined) {
            return deny("Only the main conversation can prune its context; a subagent's ends with its task.");
        }
        this.callSession = input.session_id;
        return {};
    }

    // Ends the CLI's turn at the armed call's result, which is what ends the leg.
    private afterCall(input: HookInput): SyncHookJSONOutput {
        if (this.armed === undefined || this.armed.callId !== undefined || input.hook_event_name !== "PostToolUse") {
            return {};
        }
        this.armed.callId = input.tool_use_id;
        this.stopping = true;
        return { continue: false, stopReason: STOP_REASON };
    }

    private tally(more: Partial<ContextPrune>): void {
        this.unreported = addPrunes(this.unreported, more);
    }

    // The next usage frame carries what was cleared since the last one (turn-usage.ts sums them).
    private reported(event: AgentEvent): AgentEvent {
        const contextPrune = this.unreported;
        if (event.kind !== "usage" || contextPrune === undefined) {
            return event;
        }
        this.unreported = undefined;
        return { ...event, contextPrune };
    }

    private notice(text: string): void {
        if (this.deps.conversationId !== undefined) {
            turnRunOf(this.deps.conversations, this.deps.conversationId)?.note({ role: "notice", text });
        }
    }
}

// The turn's prune, where its plan mounted the tool and its session is kept where a copy can be written beside it.
export const contextPruneOf = (
    conversations: Pick<ConversationActors, "holdings">,
    request: Pick<AgentRequest, "tools" | "spec" | "signal">,
): ContextPruneTurn | undefined =>
    request.tools.contextPrune !== true || request.spec.sessionStore === undefined
        ? undefined
        : new ContextPruneTurn({
              sessionStore: request.spec.sessionStore,
              conversationId: request.spec.conversationId,
              conversations,
              signal: request.signal,
          });

// The turn's options with the prune's hooks after every other, timed as the rest are (hook-timing.ts).
export const withPruneHooks = (prune: ContextPruneTurn | undefined, request: Pick<AgentRequest, "hooks">, options: Options): Options =>
    prune === undefined
        ? options
        : { ...options, hooks: mergeHooks(options.hooks ?? {}, timedHooks(namedHooks("context-prune", prune.hooks), request.hooks.hookTimed)) };

// The turn's frames: one CLI's, or leg after leg on a turn that can prune its context.
export const turnStream = (prune: ContextPruneTurn | undefined, args: PruneLegArgs, prompt: string): AsyncIterable<AgentEvent> =>
    prune === undefined ? streamSdk({ ...args, prompt: promptInput(prompt, args.steering) }) : prune.legs(args, prompt);
