import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { PARK_KINDS } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { withCacheTtl } from "../turn/prompt-cache.js";
import type { TurnFrames } from "./frame-reducers.js";

// A frame's rewrites on its way from the runtime to the stream: pure per-frame functions, and the one stream-level
// insertion, the failure a silent ending gets ahead of `done`. Failure frames take their dressing from
// classify-failure.ts instead.

// Who served and who asked, stamped onto every frame that answers "whose account" so no two sites can disagree.
export interface Attribution {
    readonly account?: string;
    readonly actor?: string;
}

// The frames a reader keys by account: the session a turn is on, what it cost, and the allowance it read.
const ATTRIBUTED: ReadonlySet<AgentEvent["kind"]> = new Set(["session", "usage", "rate_limit_info", "allowance_usage", "account_usage"]);

/** Every rewrite a frame other than a failure takes on its way out. */
export const decorateFrame = (
    event: AgentEvent,
    turn: { readonly attribution: Attribution; readonly provider: string; readonly oauth: boolean; readonly spawned?: boolean },
): AgentEvent => {
    // The stream can only measure a TTL from a request that wrote cache; the credential's own rule finishes a frame carrying
    // just the instant, so every reader downstream sees the same deadline. A spawned child's turn writes 5-minute entries.
    if (event.kind === "context_usage") {
        return withCacheTtl(event, turn.provider, turn.oauth, turn.spawned);
    }
    if (!ATTRIBUTED.has(event.kind)) {
        return event;
    }
    const stamped = { ...event, ...turn.attribution };
    // The provider a session belongs to, said with it: a window binds the session to the provider the daemon ran the turn on,
    // never to the one it last asked for, which a move off a refused API key (key-move.ts) leaves behind.
    return stamped.kind === "session" ? { ...stamped, provider: turn.provider } : stamped;
};

// The sentence for a turn that ended with nothing to show for itself, otherwise indistinguishable from a finished one: no
// prose, no card it parked on and no file changed. None for a turn never answered, one the user stopped, and one that
// already failed. Asked at the `done` frame, where every reading is final.
export const silentEnding = (frames: Pick<TurnFrames, "readings" | "verification" | "metrics">, aborted: boolean): string | undefined => {
    const { failure, silence } = frames.readings();
    const addressedUser = silence.proseChars > 0 || PARK_KINDS.some((kind) => silence.kinds.has(kind));
    if (aborted || failure !== undefined || !silence.answered || addressedUser || frames.verification.edited().length > 0) {
        return undefined;
    }
    // Tool calls mean the turn got somewhere before stopping; none means it never got past its first thought.
    const calls = frames.metrics.calls();
    const did = calls === 0 ? "the model started and then stopped" : `${calls} tool call${calls === 1 ? "" : "s"} and then a stop`;
    return `The turn ended with nothing to show for it: ${did}, no reply and no change to a file. Nothing failed: the session is intact, so carrying on continues from where it stopped.`;
};

// Injected ahead of `done`, so a silent ending runs the same path a provider failure does (activity, log, ledger,
// Attention). `silent` is a callback since its state is only final once the stream is.
export async function* withSilentEnding(frames: AsyncIterable<AgentEvent>, silent: () => string | undefined): AsyncGenerator<AgentEvent> {
    for await (const event of frames) {
        if (event.kind === "done") {
            const message = silent();
            if (message !== undefined) {
                // Uncoded on purpose: it lets the chat answer with a Continue press, not a dead end. Worded here, so its own line.
                yield { kind: "error", message, own: true };
            }
        }
        yield event;
    }
}
