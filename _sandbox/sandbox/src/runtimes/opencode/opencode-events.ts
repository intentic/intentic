import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client";
import { sleep, unlessAborted, within } from "@intentic/base/async";
import { isAppForm, type OpenCodeForm } from "./opencode-forms.js";

// One server's event stream, read once and handed to every listener. OpenCode 2 publishes a single stream for the whole
// server, every directory and session on it, live only: what happens while nobody is subscribed is never sent again.
// So the stream is opened at boot, before any turn can prompt, and a turn listens on it rather than opening its own. A
// stream that drops while its server still runs is opened again, and every listener is told it resumed, so a turn reads
// back from the server what went by in between (opencode-agent.ts) instead of waiting on an ending it never heard.

export interface OpenCodeListener {
    readonly event: (event: OpenCodeEvent) => void;
    // Whether a form an MCP server raised is this listener's to answer. Such a form names no session (opencode-forms.ts), so
    // it is handed to the one listener that takes it, the newest where a conversation has two, and no other hears of it.
    readonly takes?: (form: OpenCodeForm) => boolean;
    // The stream is gone and with it every event from here on, so a turn waiting on its end would wait for ever.
    readonly lost: (reason: Error) => void;
    // The stream dropped and is open again: whatever was sent in between was never heard.
    readonly resumed?: () => void;
}

export interface OpenCodeEvents {
    // Hears every event from now on, until the returned function is called.
    readonly listen: (listener: OpenCodeListener) => () => void;
    // Ends the stream for good; idempotent.
    readonly close: () => void;
    // Ends it for a reason the caller learned elsewhere (the server exited), telling every listener it is lost. Not
    // reported to `ended`: the caller already knows.
    readonly lose: (reason: Error) => void;
}

/**
 * Asks `look` now, then again each time an event `concerns` it, and whenever the stream reopened (what went by while it
 * was down was never heard), until it says yes, `timeoutMs` passes, or the stream is lost. Listening starts before the
 * first ask, so a change that lands while it is in flight is asked about again rather than missed. Nothing
 * runs between events: what OpenCode says changed is what is asked about. A `look` that throws ends the wait with it.
 */
export const lookOnEvents = async (
    events: Pick<OpenCodeEvents, "listen">,
    concerns: (event: OpenCodeEvent) => boolean,
    look: () => boolean | Promise<boolean>,
    timeoutMs: number,
): Promise<"found" | "expired" | "lost"> => {
    let due = true;
    let lost = false;
    let wake = (): void => {};
    const nudge = (): void => {
        due = true;
        wake();
    };
    const unlisten = events.listen({
        event: (event) => {
            if (concerns(event)) {
                nudge();
            }
        },
        resumed: nudge,
        lost: () => {
            lost = true;
            wake();
        },
    });
    const expiry = new AbortController();
    const deadline = setTimeout(() => expiry.abort(), timeoutMs);
    try {
        for (;;) {
            if (due) {
                due = false;
                // each ask follows the event that made it due
                if (await look()) {
                    return "found";
                }
                continue;
            }
            if (lost) {
                return "lost";
            }
            if (expiry.signal.aborted) {
                return "expired";
            }
            await unlessAborted(new Promise<void>((resolve) => (wake = resolve)), expiry.signal, undefined);
            wake = () => {};
        }
    } finally {
        clearTimeout(deadline);
        unlisten();
    }
};

// How long the stream gets to say it is connected; a server that has printed its address answers within milliseconds.
const CONNECT_TIMEOUT_MS = 15_000;

// How many times in a row a dropped stream is opened again while its server runs, and how long before each try (times
// the try's number): a server that keeps refusing its stream is treated as gone, as it was before streams reopened.
const REOPENS = 3;
const REOPEN_BACKOFF_MS = 250;

/**
 * Opens the server's event stream and resolves once the server has confirmed it (its first event), so nothing a turn
 * prompts afterwards can be missed. Each event goes to every listener (an MCP server's form to the one that takes it);
 * anything that ends the stream is reported to the listeners then (`lost`) and to `ended`, which is how the service
 * learns its server is no longer usable. A stream that ends before the server confirmed it fails the open instead, at
 * once and with its own error: the caller is still booting, and an `ended` then would have it forget the very boot it is
 * in the middle of.
 */
export const openEventStream = async (
    client: OpenCodeClient,
    options: {
        readonly onEvent?: (event: OpenCodeEvent) => void;
        readonly ended: (reason: Error) => void;
        // Whether the server behind the stream still runs; absent never reopens a dropped stream.
        readonly alive?: () => boolean;
        // The stream reopened after a drop, said after every listener heard it.
        readonly onResume?: () => void;
        // A form an MCP server raised that no listener takes, with the directory it was raised in.
        readonly onUnclaimedForm?: (form: OpenCodeForm, directory: string | undefined) => void;
    },
): Promise<OpenCodeEvents> => {
    const stop = new AbortController();
    const listeners = new Set<OpenCodeListener>();
    let closed = false;
    // Set by the server's own confirmation; until then a failure belongs to the open, not to `ended`.
    let confirmed = false;
    const ready = Promise.withResolvers<boolean>();
    // Lets the stream go for good, telling every listener why unless it is the caller's own quiet close.
    const shut = (reason?: Error): void => {
        closed = true;
        stop.abort();
        if (reason !== undefined) {
            for (const listener of listeners) {
                listener.lost(reason);
            }
        }
        listeners.clear();
    };
    const end = (reason: Error): void => {
        if (closed) {
            return;
        }
        shut(reason);
        if (confirmed) {
            options.ended(reason);
        } else {
            ready.reject(reason);
        }
    };
    // Whether the next `server.connected` is a reopened stream's rather than the first.
    let reopening = false;
    const connected = (): void => {
        confirmed = true;
        ready.resolve(true);
        if (!reopening) {
            return;
        }
        reopening = false;
        for (const listener of listeners) {
            listener.resumed?.();
        }
        options.onResume?.();
    };
    const deliver = (event: OpenCodeEvent): void => {
        options.onEvent?.(event);
        if (event.type === "form.created" && isAppForm(event.data.form)) {
            const { form } = event.data;
            const taker = [...listeners].findLast((listener) => listener.takes?.(form) === true);
            if (taker === undefined) {
                options.onUnclaimedForm?.(form, event.location?.directory);
            } else {
                taker.event(event);
            }
            return;
        }
        for (const listener of listeners) {
            listener.event(event);
        }
    };
    // One subscription, read to its end; what ended it.
    const subscribeOnce = async (): Promise<Error> => {
        try {
            for await (const event of client.event.subscribe({ signal: stop.signal })) {
                if (event.type === "server.connected") {
                    connected();
                } else {
                    deliver(event);
                }
            }
            return new Error("OpenCode's event stream ended.");
        } catch (error) {
            return error instanceof Error ? error : new Error(String(error));
        }
    };
    void (async () => {
        let reopens = 0;
        // allow(product-polling): one subscription to the end, then another after a backoff while the server runs and tries remain (a stream that came back and said so starts its count again): a retry after a failure, never a look
        for (;;) {
            const failure = await subscribeOnce();
            if (!reopening) {
                reopens = 0;
            }
            if (closed || !confirmed || reopens >= REOPENS || options.alive?.() !== true) {
                end(failure);
                return;
            }
            reopens += 1;
            reopening = true;
            // Cut short by a close, which the check below then reads.
            await sleep(REOPEN_BACKOFF_MS * reopens, { signal: stop.signal });
            if (closed) {
                return;
            }
        }
    })();
    const answered = await within(ready.promise, CONNECT_TIMEOUT_MS, false);
    if (!answered || closed) {
        const reason = new Error("OpenCode's event stream did not connect.");
        end(reason);
        throw reason;
    }
    return {
        listen: (listener) => {
            if (closed) {
                listener.lost(new Error("OpenCode's event stream ended."));
                return () => {};
            }
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        close: () => shut(),
        lose: shut,
    };
};
