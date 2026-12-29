import { createBackoff, sleep } from "@intentic/base/async";
// One long-poll loop + Bot API caller per configured bot, alive while the daemon reports an enabled listener
// automation; a module singleton for the reconcile loop and the listener. No SDK: the Bot API is HTTPS+JSON, an
// outbound `getUpdates` loop needing no public URL; this file adds the pool, identity probe, and error taxonomy.

const API_BASE = "https://api.telegram.org";
// Long-poll hold, capped by Telegram at ~50s; an empty result after that is idle cost, not latency.
const POLL_TIMEOUT_S = 50;
// Backoff after a transient poll failure (network blip, 5xx, a 429 with no retry_after), doubling to the cap.
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
// Only kinds this gateway acts on; fewer keeps the rest out of the loop, not filtered after. Messages wake turns, a
// button press is a status card's Stop, and the bot's own membership changing is it being added to a group.
export const ALLOWED_UPDATES = ["message", "channel_post", "callback_query", "my_chat_member"];

// The bits of a Telegram user this gateway reads. `is_bot` is what keeps a room of bots from waking each other.
export interface TelegramUser {
    readonly id: number;
    readonly is_bot?: boolean;
    readonly username?: string;
    readonly first_name?: string;
    readonly last_name?: string;
}

export interface TelegramChat {
    readonly id: number;
    // "private" | "group" | "supergroup" | "channel", an open string, since Telegram adds kinds.
    readonly type: string;
    readonly title?: string;
    readonly username?: string;
}

export interface TelegramForwardOrigin {
    // "user" | "hidden_user" | "chat" | "channel", an open string as a chat's.
    readonly type: string;
    readonly sender_user?: TelegramUser;
    // All that is known of somebody who hides their account from forwards.
    readonly sender_user_name?: string;
    readonly sender_chat?: TelegramChat;
    readonly chat?: TelegramChat;
}

export interface TelegramMessage {
    readonly message_id: number;
    readonly from?: TelegramUser;
    readonly chat: TelegramChat;
    readonly date: number;
    readonly text?: string;
    readonly caption?: string;
    // Forum topics: a supergroup's threads. The reply has to carry it back or the answer lands in "General".
    readonly message_thread_id?: number;
    // Whether `message_thread_id` names a forum topic (rather than a reply thread in an ordinary supergroup).
    readonly is_topic_message?: boolean;
    readonly reply_to_message?: TelegramMessage;
    // Whose words these are when `from` only passed them on; `type` says which of the rest is there.
    readonly forward_origin?: TelegramForwardOrigin;
    readonly entities?: ReadonlyArray<{ type: string; offset: number; length: number }>;
    readonly caption_entities?: ReadonlyArray<{ type: string; offset: number; length: number }>;
    readonly photo?: ReadonlyArray<{ file_id: string; file_size?: number }>;
    readonly document?: { file_id: string; file_name?: string; mime_type?: string };
    readonly voice?: { file_id: string; duration?: number; mime_type?: string };
    readonly audio?: { file_id: string; file_name?: string; duration?: number };
    readonly video?: { file_id: string; file_name?: string; duration?: number };
}

// A button under one of our messages pressed: who pressed it, on which message, and what the button carried.
export interface TelegramCallbackQuery {
    readonly id: string;
    readonly from: TelegramUser;
    readonly message?: Pick<TelegramMessage, "message_id" | "chat">;
    readonly data?: string;
}

// The bot's own membership in a chat changed: added, promoted, removed.
export interface TelegramMemberUpdate {
    readonly chat: TelegramChat;
    readonly old_chat_member: { readonly status: string };
    readonly new_chat_member: { readonly status: string; readonly user: TelegramUser };
}

export interface TelegramUpdate {
    readonly update_id: number;
    readonly message?: TelegramMessage;
    readonly channel_post?: TelegramMessage;
    readonly callback_query?: TelegramCallbackQuery;
    readonly my_chat_member?: TelegramMemberUpdate;
}

export interface TelegramConnection {
    readonly botToken: string;
    // The Bot API caller: `call("sendMessage", { chat_id, text })`. Rejects with TelegramApiError on `ok: false`.
    readonly call: <T>(method: string, body?: object) => Promise<T>;
    // Bot's own id and @username: how the listener recognizes a mention or self-reply and ignores its own messages.
    readonly selfId: number;
    readonly username: string;
    // Whether updates arrive now: false from a failed poll until the next good one.
    readonly hearing: () => boolean;
    // Starts the poll loop; `onFatal` fires once, after the connection has already left the pool; `onRetry` on every
    // failed poll the loop waits out; `onChange` when `hearing` turned.
    readonly listen: (
        onUpdate: (update: TelegramUpdate) => void,
        onFatal: (error: Error) => void,
        onRetry: (error: unknown, waitMs: number) => void,
        onChange: () => void,
    ) => void;
}

const connections = new Map<string, TelegramConnection>();
// Per-token teardown beside the pool, since closing addresses a bot by its token, not a connection object.
const closers = new Map<string, () => void>();

export const telegramConnection = (botToken: string): TelegramConnection | undefined => connections.get(botToken);
export const telegramConnections = (): ReadonlyMap<string, TelegramConnection> => connections;

export const closeTelegramConnection = (botToken: string): void => {
    connections.delete(botToken);
    closers.get(botToken)?.();
    closers.delete(botToken);
};

// Fatal: retrying the same token can never succeed; the caller should pause it. Message names what to fix.
export class FatalTelegramError extends Error {}

// Telegram's `{ ok: false, error_code, description }`; description is the only human-readable part, so it rides on the
// error.
export class TelegramApiError extends Error {
    constructor(
        readonly code: number,
        readonly description: string,
        readonly retryAfterMs?: number,
    ) {
        super(`telegram ${code}: ${description}`);
    }
}

interface ApiEnvelope<T> {
    readonly ok: boolean;
    readonly result?: T;
    readonly error_code?: number;
    readonly description?: string;
    readonly parameters?: { retry_after?: number };
}

const callWith = async <T>(botToken: string, method: string, body: object | undefined, signal: AbortSignal | undefined): Promise<T> => {
    const res = await fetch(`${API_BASE}/bot${botToken}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
        ...(signal === undefined ? {} : { signal }),
    });
    const envelope = (await res.json()) as ApiEnvelope<T>;
    if (!envelope.ok) {
        const retryAfter = envelope.parameters?.retry_after;
        throw new TelegramApiError(
            envelope.error_code ?? res.status,
            envelope.description ?? "no description",
            retryAfter === undefined ? undefined : retryAfter * 1_000,
        );
    }
    return envelope.result as T;
};

// 401/403/404 mean a dead or wrong token; 409 is a configuration clash, Telegram allows only one reader per bot. Never
// clears a webhook it did not set itself: it could break whatever else the owner pointed the bot at. The one it set for a
// hosted sleep is cleared before the first poll (`OpenOptions.reclaim`, wake.ts).
const fatalMessage = (error: TelegramApiError): string | undefined => {
    if (error.code === 401 || error.code === 404) {
        return `Telegram rejected the bot token (${error.description}): paste a fresh token from @BotFather on the Telegram capability`;
    }
    if (error.code === 403) {
        return `Telegram refused this bot (${error.description}): it may have been deleted or blocked; check it with @BotFather`;
    }
    if (error.code === 409) {
        return `Another reader is already receiving this bot's updates (${error.description}): remove its webhook, or give this sandbox a bot of its own`;
    }
    return undefined;
};

export interface OpenOptions {
    // (2026-11-27) Clears the webhook this sandbox set for a hosted sleep, before the first poll (wake.ts), and answers
    // whether Telegram kept the bot's updates for it meanwhile, which are then polled rather than skipped. `conflict`:
    // the tail read was refused 409, so some webhook is set.
    readonly reclaim?: (call: TelegramConnection["call"], conflict: boolean) => Promise<boolean>;
}

// A connect's refusal as the reconcile loop reads it: a fatal one names the fix, anything else retries next reconcile.
const connectFailure = (error: TelegramApiError): Error => {
    const message = fatalMessage(error);
    return message === undefined ? error : new FatalTelegramError(message);
};

export const openTelegramConnection = async (botToken: string, options: OpenOptions = {}): Promise<TelegramConnection> => {
    // The calls that make a connection: a transient failure retries next reconcile, a fatal one names the fix.
    const connectCall = async <T>(method: string, body?: object): Promise<T> =>
        callWith<T>(botToken, method, body, undefined).catch((error: Error) => {
            throw error instanceof TelegramApiError ? connectFailure(error) : error;
        });

    const identity = await connectCall<TelegramUser>("getMe");
    if (identity.username === undefined) {
        throw new FatalTelegramError("Telegram accepted the token but the bot has no username: give it one with @BotFather");
    }

    // Starts from now, not the backlog: Telegram queues updates 24h, and replaying them after a restart would wake the
    // agent on stale chatter. The tail read (`offset: -1`) marks where to resume; a failure here fails the whole
    // connect. After a hosted sleep the backlog is the point: it is what arrived while the sandbox slept, so polling
    // starts from Telegram's queue instead (no offset), once the sandbox's own webhook is gone.
    const startOffset = async (): Promise<number | undefined> => {
        if ((await options.reclaim?.(connectCall, false)) === true) {
            return undefined;
        }
        try {
            const tail = await callWith<TelegramUpdate[]>(botToken, "getUpdates", { offset: -1, timeout: 0 }, undefined);
            const last = tail.at(-1);
            return last === undefined ? undefined : last.update_id + 1;
        } catch (error) {
            // A webhook this sandbox set itself is no other reader: cleared, and the queue it held polled.
            if (error instanceof TelegramApiError && error.code === 409 && (await options.reclaim?.(connectCall, true)) === true) {
                return undefined;
            }
            throw error instanceof TelegramApiError ? connectFailure(error) : error;
        }
    };
    let offset = await startOffset();

    // Aborts the in-flight poll on close, so it can't outlive its connection and collide with the next (409).
    const aborter = new AbortController();
    let closed = false;
    // The calls above were answered, so the bot is heard until a poll says otherwise.
    let hearing = true;

    const connection: TelegramConnection = {
        botToken,
        selfId: identity.id,
        username: identity.username,
        hearing: () => hearing,
        call: (method, body) => callWith(botToken, method, body, undefined),
        listen: (onUpdate, onFatal, onRetry, onChange) => {
            const ladder = createBackoff({ floorMs: RETRY_MIN_MS, capMs: RETRY_MAX_MS });
            const hears = (now: boolean): void => {
                if (now !== hearing) {
                    hearing = now;
                    onChange();
                }
            };
            const loop = async (): Promise<void> => {
                // allow(product-polling): getUpdates is a long poll, held open by Telegram until an update comes;
                // the webhook needs a public address (taken only around a hosted sleep, wake.ts), and a sleep here is only error backoff.
                for (;;) {
                    // `closed` flips from the closer below on another task's turn, hence a re-read each pass, not a
                    // loop condition.
                    if (closed) {
                        return;
                    }
                    // After a failed poll the next asks to be answered at once: held, it would say the bot is heard again
                    // only at the next message or the end of the hold.
                    const holdS = hearing ? POLL_TIMEOUT_S : 0;
                    try {
                        const updates = await callWith<TelegramUpdate[]>(
                            botToken,
                            "getUpdates",
                            { ...(offset === undefined ? {} : { offset }), timeout: holdS, allowed_updates: ALLOWED_UPDATES },
                            aborter.signal,
                        );
                        // Only a held poll proves the way clear: where just those fail, the waits keep growing.
                        if (holdS > 0) {
                            ladder.reset();
                        }
                        hears(true);
                        for (const update of updates) {
                            // Advances before handling: the offset acknowledges it, so a throwing listener isn't
                            // redelivered forever.
                            offset = update.update_id + 1;
                            onUpdate(update);
                        }
                    } catch (error) {
                        if (closed) {
                            return;
                        }
                        const fatal = error instanceof TelegramApiError ? fatalMessage(error) : undefined;
                        if (fatal !== undefined) {
                            // Leaves the pool before reporting, or the reconcile loop would still read this dead entry
                            // as healthy.
                            closeTelegramConnection(botToken);
                            onFatal(new FatalTelegramError(fatal));
                            return;
                        }
                        hears(false);
                        const rung = ladder.next();
                        const wait = error instanceof TelegramApiError ? (error.retryAfterMs ?? rung) : rung;
                        onRetry(error, wait);
                        await sleep(wait);
                    }
                }
            };
            void loop();
        },
    };
    connections.set(botToken, connection);
    closers.set(botToken, () => {
        closed = true;
        aborter.abort();
    });
    return connection;
};
