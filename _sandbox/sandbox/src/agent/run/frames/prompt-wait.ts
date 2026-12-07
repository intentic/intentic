import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { ANSWERED_FRAMES } from "./frame-reducers.js";

/* A MODEL READING ITS PROMPT SAYS SO (2026-12-05). A server on the owner's own hardware can take minutes to read a long
   prompt before its first token, and no loop says anything meanwhile: the chat looked dead, and two such turns were
   cancelled with nothing said. On a turn with local timeouts (TurnSpec.timeouts) a request left unanswered for a few
   seconds puts a status line up beside the composer (an `agent_status` entry, the live state every runtime's own
   extensions use), said again each minute with how long it has waited and gone once the model's first word arrives.
   Laid over the runtime's frames outside every watchdog, so the line it says is never taken for the loop's activity. */

/** The status entry's key: one line, replaced as it is said again, cleared once the model answers. */
export const PROMPT_WAIT_KEY = "prompt-wait";

/** How long a request goes unanswered before the line goes up: past a cloud API's usual first token. */
const PROMPT_WAIT_AFTER_MS = 10_000;

/** How often the line is said again with the time waited. */
const PROMPT_WAIT_EVERY_MS = 60_000;

const withCommas = (value: number): string => Math.round(value).toLocaleString("en-US");

/** The line: how long it has waited, and how big the request is where a frame of this turn said so. */
export const promptWaitText = (waitedMs: number, tokens: number | undefined): string => {
    const minutes = Math.floor(waitedMs / 60_000);
    const size = tokens === undefined ? "" : ` (about ${withCommas(tokens)} tokens)`;
    const waited = minutes < 1 ? "" : `, ${String(minutes)} min so far`;
    return `The model is reading the prompt${size}${waited}. A model on your own hardware can take minutes before its first word.`;
};

const OPEN = new Set(["pending", "in_progress"]);
const SETTLED = new Set(["completed", "failed"]);

// What the stream says of the request in flight: a top-level tool call still running means nothing is asked of the
// model; its last one settling means the loop asks again; the model's first word answers.
interface WaitState {
    readonly open: Set<string>;
    since: number | undefined;
    tokens: number | undefined;
}

// Whether a frame is the model's own answer at the top level (a subagent's words are not the turn's request answered).
const answers = (event: AgentEvent): boolean =>
    (ANSWERED_FRAMES.has(event.kind) && !("parentToolUseId" in event && event.parentToolUseId !== undefined)) ||
    event.kind === "error" ||
    event.kind === "done";

const observe = (state: WaitState, event: AgentEvent, now: number): void => {
    if (event.kind === "context_usage") {
        state.tokens = event.tokens;
    }
    if (answers(event)) {
        state.since = undefined;
    }
    const topLevel = !("parentToolUseId" in event && event.parentToolUseId !== undefined);
    if (!topLevel || (event.kind !== "tool_call" && event.kind !== "tool_call_update") || event.status === undefined) {
        return;
    }
    if (OPEN.has(event.status)) {
        state.open.add(event.id);
    } else if (SETTLED.has(event.status) && state.open.delete(event.id) && state.open.size === 0) {
        state.since = now;
    }
};

const TICK: unique symbol = Symbol("prompt-wait-tick");

// The next frame, or TICK once `ms` passes first; the pull keeps running for the next look.
const nextOr = async <T>(pending: Promise<T>, ms: number): Promise<T | typeof TICK> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = new Promise<typeof TICK>((resolve) => {
        timer = setTimeout(() => resolve(TICK), Math.max(0, ms));
    });
    try {
        return await Promise.race([pending, tick]);
    } finally {
        clearTimeout(timer);
    }
};

export interface PromptWaitTiming {
    readonly afterMs?: number;
    readonly everyMs?: number;
}

/**
 * The runtime's frames with the waiting line put up while a request goes unanswered past `afterMs`, said again every
 * `everyMs`, and cleared just before the frame that answers it. Every frame of the runtime passes through as it came.
 */
export async function* withPromptWait(frames: AsyncIterable<AgentEvent>, timing: PromptWaitTiming = {}): AsyncGenerator<AgentEvent> {
    const afterMs = timing.afterMs ?? PROMPT_WAIT_AFTER_MS;
    const everyMs = timing.everyMs ?? PROMPT_WAIT_EVERY_MS;
    const iterator = frames[Symbol.asyncIterator]();
    // The turn opens on a request to the model.
    const state: WaitState = { open: new Set(), since: Date.now(), tokens: undefined };
    let saidAt: number | undefined;
    let pending: Promise<IteratorResult<AgentEvent>> | undefined;
    let finished = false;
    try {
        // allow(product-polling): a display of elapsed time, not a look for a change: the waiting line goes up once a request is unanswered past `afterMs` and says the minutes so far every `everyMs`, while frames pass at once.
        for (;;) {
            pending ??= iterator.next();
            const since = state.open.size === 0 ? state.since : undefined;
            const result =
                since === undefined ? await pending : await nextOr(pending, (saidAt === undefined ? since + afterMs : saidAt + everyMs) - Date.now());
            if (result === TICK) {
                saidAt = Date.now();
                yield { kind: "agent_status", key: PROMPT_WAIT_KEY, text: promptWaitText(saidAt - (since ?? saidAt), state.tokens) };
                continue;
            }
            pending = undefined;
            if (result.done === true) {
                finished = true;
                return;
            }
            const event = result.value;
            observe(state, event, Date.now());
            if (saidAt !== undefined && (state.since === undefined || state.open.size > 0)) {
                saidAt = undefined;
                yield { kind: "agent_status", key: PROMPT_WAIT_KEY, text: null };
            }
            yield event;
        }
    } finally {
        // Stopped early by the reader: the runtime is told, without waiting on a pull it may never answer.
        if (!finished) {
            // allow(silent-catch): the reader that could hear a failed teardown has gone; the runtime's own layers report it.
            void iterator.return?.(undefined)?.catch(() => undefined);
        }
    }
}
