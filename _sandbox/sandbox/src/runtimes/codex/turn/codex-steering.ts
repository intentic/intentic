import { z } from "zod";
import type { CodexAppServerConnection, CodexEvent, JsonValue } from "../codex-app-server.js";

// A request app-server answered with a JSON-RPC error. `code` and `data` travel with the sentence, so a refusal is read
// by its fields, which hold from release to release, rather than by its words.
export class CodexRpcError extends Error {
    constructor(
        message: string,
        readonly code: number | undefined,
        readonly data: unknown,
    ) {
        super(message);
        this.name = "CodexRpcError";
    }
}

// Codex's cap on one request's input (MAX_USER_INPUT_TEXT_CHARS, codex-rs/protocol/src/user_input.rs, 0.172): the
// characters of every text item in the input array summed, turn/start and turn/steer alike. Checked before anything
// about the turn, so a message over it is refused whatever the turn is doing.
export const CODEX_INPUT_LIMIT = 1 << 20;

const INVALID_PARAMS = -32602;

// The data of Codex's refusal of an input over its cap (turn_processor.rs input_too_large_error, 0.172).
const InputTooLargeSchema = z.object({
    input_error_code: z.literal("input_too_large"),
    max_chars: z.number().optional().catch(undefined),
    actual_chars: z.number().optional().catch(undefined),
});

// Codex's cap and the input's length, as its refusal names them.
interface InputTooLarge {
    readonly max: number | undefined;
    readonly actual: number | undefined;
}

/** Codex's refusal of an input over its cap, read by its code and data; undefined for any other error. */
const inputTooLarge = (error: unknown): InputTooLarge | undefined => {
    if (!(error instanceof CodexRpcError) || error.code !== INVALID_PARAMS) {
        return undefined;
    }
    const parsed = InputTooLargeSchema.safeParse(error.data);
    return parsed.success ? { max: parsed.data.max_chars, actual: parsed.data.actual_chars } : undefined;
};

/** A text's length as Codex counts it: Unicode scalar values (Rust's chars().count()), so a surrogate pair is one. */
const codexChars = (text: string): number => {
    let pairs = 0;
    for (let index = 0; index < text.length - 1; index += 1) {
        const unit = text.charCodeAt(index);
        const next = text.charCodeAt(index + 1);
        if (unit >= 0xd800 && unit <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
            pairs += 1;
            index += 1;
        }
    }
    return text.length - pairs;
};

const PREVIEW_CHARS = 60;

// The message's opening words, enough to tell which one it was.
const previewOf = (text: string): string => {
    const opening = Array.from(text.slice(0, PREVIEW_CHARS * 4).replace(/\s+/g, " ").trim());
    return opening.length > PREVIEW_CHARS ? `${opening.slice(0, PREVIEW_CHARS).join("")}…` : opening.join("");
};

const count = (value: number): string => value.toLocaleString("en-US");

// What the person reads for a message Codex would not take: it was reported delivered when it was sent, so the turn
// says it did not arrive, and why. Codex's own advisory channel, which never fails the turn.
const undelivered = (text: string, chars: number, limit: number): CodexEvent => ({
    type: "warning",
    message: `A message sent while this turn ran did not reach Codex: "${previewOf(text)}" is ${count(chars)} characters long, past the ${count(limit)} Codex takes in one message. Send it again shorter, or save it to a file and point to the file.`,
});

const textInput = (text: string): JsonValue => ({ type: "text", text, text_elements: [] });

// The turn a turn/steer landed on, normally the one already running. Read rather than assumed, since a steer that opened
// a new turn would otherwise send later frames to a dead id.
const SteeredSchema = z.object({ turnId: z.string() });

// Moves the held messages the next start carries into `batch`: from the front, as many as fit under the cap together
// (one alone once a start was refused as too large), each over the cap by itself left out with a notice.
function* takeBatch(waiting: string[], limit: number, alone: boolean, batch: string[]): Generator<CodexEvent> {
    let total = 0;
    while (waiting.length > 0) {
        const text = waiting[0]!;
        const chars = codexChars(text);
        if (chars > limit) {
            waiting.shift();
            yield undelivered(text, chars, limit);
            continue;
        }
        if (batch.length > 0 && (alone || total + chars > limit)) {
            return;
        }
        waiting.shift();
        batch.push(text);
        total += chars;
    }
}

/* Messages for a running Codex turn, held until each is steered into it or carried by the follow-up turn on the same
   thread. A refusal about the turn (none running, a review, another turn id, a shutdown) holds every later message for
   that follow-up. A refusal about one message alone (over Codex's cap) drops that message with a notice and lets the next
   carry on: before this, one oversized message held every later one, then sank the follow-up that carried them all. */
export const codexSteering = (connection: Pick<CodexAppServerConnection, "request">, threadId: string, signal: AbortSignal) => {
    const waiting: string[] = [];
    let active = false;
    let refused = false;
    // Codex's cap as last heard: its own figure, once a refusal named one.
    let limit = CODEX_INPUT_LIMIT;
    const dropped = (text: string, tooLarge: InputTooLarge): CodexEvent => {
        limit = tooLarge.max !== undefined && tooLarge.max > 0 ? Math.min(limit, tooLarge.max) : limit;
        return undelivered(text, tooLarge.actual ?? codexChars(text), tooLarge.max ?? limit);
    };

    return {
        hold: (text: string): void => {
            waiting.push(text);
        },
        pending: (): boolean => waiting.length > 0,
        // The turn the run follows went live: steering may reach it again.
        started: (): void => {
            active = true;
            refused = false;
        },
        ended: (): void => {
            active = false;
        },

        /** Steers each held message into the running turn, in order; `landed` hears the turn each one landed on. */
        async *steer(turnId: string, landed: (turnId: string) => void): AsyncGenerator<CodexEvent> {
            if (!active || refused) {
                return;
            }
            let expected = turnId;
            while (waiting.length > 0 && !signal.aborted) {
                const text = waiting[0]!;
                try {
                    const result = await connection.request("turn/steer", { threadId, expectedTurnId: expected, input: [textInput(text)] });
                    expected = SteeredSchema.parse(result).turnId;
                    waiting.shift();
                    landed(expected);
                } catch (error) {
                    const tooLarge = inputTooLarge(error);
                    if (tooLarge === undefined) {
                        refused = true;
                        return;
                    }
                    waiting.shift();
                    yield dropped(text, tooLarge);
                }
            }
        },

        /**
         * Starts the follow-up turn with what was held and returns its id; undefined when nothing deliverable was left.
         * What does not fit in one request stays held, to be steered into that turn once it runs. A start refused as too
         * large (a Codex whose cap is not this client's) is cut down to its first message, then that one is dropped, so
         * each refusal moves on; any other refusal throws, as it always has.
         */
        async *followup(start: (input: readonly JsonValue[]) => Promise<string>): AsyncGenerator<CodexEvent, string | undefined> {
            let alone = false;
            while (waiting.length > 0 && !signal.aborted) {
                const batch: string[] = [];
                yield* takeBatch(waiting, limit, alone, batch);
                if (batch.length === 0) {
                    continue;
                }
                try {
                    return await start(batch.map(textInput));
                } catch (error) {
                    const tooLarge = inputTooLarge(error);
                    if (tooLarge === undefined) {
                        throw error;
                    }
                    if (batch.length === 1) {
                        yield dropped(batch[0]!, tooLarge);
                    } else {
                        waiting.unshift(...batch);
                        alone = true;
                    }
                }
            }
            return undefined;
        },
    };
};
