import type { SubagentWait } from "@intentic/sandbox-contract/schemas/subagent-wait";
import type { Services } from "../../../composition.js";
import { opt } from "../../../opt.js";
import { ROSTER } from "../../../conversations/actor/subagent-roster.js";
import { onRuntimeChange } from "../../../seams/runtime-feed.js";
import { CheckoutSpaceRefused } from "../../../system/resources/storage/checkout-space.js";

/** Keep a child queued for the same horizon as the memory room line. */
const DISK_ROOM_CEILING_MS = 6 * 60 * 60_000;
const RETRY_MS = 30_000;

interface Waiting {
    readonly childId: string;
    readonly since: number;
}

const LINE: Waiting[] = [];
const STOPS = new Map<string, AbortController>();

/* WOKEN BY WHAT MAKES ROOM (2026-12-07). A child behind the first in line waited 30 seconds at a time to learn whether it
   had moved up; it now waits for the line itself to move. The first in line still tries again on a clock, since free
   space on a volume changes with no event, and at once when the disk watch reaps or its level moves (`disk`,
   system/resources/storage/disk-pressure.ts) or a child ahead leaves the line. */
const WAKES = new Set<() => void>();
// Each wake takes itself out of the set as it runs, which a Set's own iteration allows.
const wakeLine = (): void => {
    for (const wake of WAKES) {
        wake();
    }
};
// Heard only while somebody waits in the line.
let unhearDisk: (() => void) | undefined;
const hearDisk = (): void => {
    unhearDisk ??= onRuntimeChange((domains) => {
        if (domains.includes("disk")) {
            wakeLine();
        }
    });
};
const unhearDiskIfEmpty = (): void => {
    if (LINE.length === 0) {
        unhearDisk?.();
        unhearDisk = undefined;
    }
};
const ordinal = (position: number): string => ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"][position - 1] ?? `number ${position}`;
const clock = (at: number): string => new Date(at).toISOString().slice(11, 16);

const note = (services: Pick<Services, "conversations">, childId: string, status: "pending" | "running", summary: string, waits?: SubagentWait): void => {
    const row = services.conversations.holdings(ROSTER).get(childId);
    if (row === undefined || row.kind !== "spawned") {
        return;
    }
    row.status = status;
    row.summary = summary;
    row.waits = waits;
    row.activityAt = Date.now();
    void services.conversations.send(row.conversationId, {
        kind: "frame",
        frame: { kind: "subagent_update", id: childId, status, summary },
    });
};

const renote = (services: Pick<Services, "conversations">): void => {
    for (const [index, waiting] of LINE.entries()) {
        const place = LINE.length > 1 ? `, ${ordinal(index + 1)} of ${LINE.length} subagents waiting for room` : "";
        note(
            services,
            waiting.childId,
            "pending",
            `Waiting for disk space since ${clock(waiting.since)} UTC${place}: the checkout does not fit on the history volume. It starts by itself when space is available (it gives up after 6 hours).`,
            { on: "disk", ...opt("place", LINE.length > 1 ? { at: index + 1, of: LINE.length } : undefined) },
        );
    }
};

const leave = (services: Pick<Services, "conversations">, childId: string): void => {
    const index = LINE.findIndex((waiting) => waiting.childId === childId);
    if (index >= 0) {
        LINE.splice(index, 1);
        renote(services);
        unhearDiskIfEmpty();
        wakeLine();
    }
};

const firstInLine = (childId: string): boolean => LINE[0]?.childId === childId;

/** Stops a child waiting for checkout space, so cancellation does not wait for another retry. */
export const stopChildDiskRoomWait = (childId: string): void => STOPS.get(childId)?.abort();

// Resolves when the line moves or room may have freed (wakeLine), after `ms` where given, and rejects on the abort.
const pause = (signal: AbortSignal, ms: number | undefined): Promise<void> =>
    new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(new DOMException("The child start was cancelled.", "AbortError"));
            return;
        }
        const timer = ms === undefined ? undefined : setTimeout(done, ms);
        const abort = (): void => {
            clearTimeout(timer);
            WAKES.delete(done);
            signal.removeEventListener("abort", abort);
            reject(new DOMException("The child start was cancelled.", "AbortError"));
        };
        function done(): void {
            clearTimeout(timer);
            WAKES.delete(done);
            signal.removeEventListener("abort", abort);
            resolve();
        }
        WAKES.add(done);
        signal.addEventListener("abort", abort, { once: true });
    });

const attemptCompose = async <T>(compose: () => Promise<T>): Promise<{ readonly value: T } | { readonly refusal: CheckoutSpaceRefused }> => {
    try {
        return { value: await compose() };
    } catch (error) {
        if (error instanceof CheckoutSpaceRefused) {
            return { refusal: error };
        }
        throw error;
    }
};

const waitForRoom = async (
    services: Pick<Services, "conversations">,
    childId: string,
    signal: AbortSignal,
    began: number,
    refusal: CheckoutSpaceRefused,
    waiting: boolean,
    now: () => number,
    retryMs: number,
): Promise<void> => {
    if (now() - began >= DISK_ROOM_CEILING_MS) {
        throw new Error(`Not started: waited 6 hours for disk space and the checkout still did not fit. ${refusal.message}`, { cause: refusal });
    }
    if (!waiting) {
        LINE.push({ childId, since: now() });
        renote(services);
        hearDisk();
    }
    await pause(signal, retryMs);
};

/** Retries a spawned child's disk-space refusal before its model gets a turn. */
export const composeWithChildDiskRoom = async <T>(
    services: Pick<Services, "conversations">,
    childId: string,
    signal: AbortSignal | undefined,
    compose: () => Promise<T>,
    options: { readonly retryMs?: number; readonly now?: () => number } = {},
): Promise<T> => {
    const row = services.conversations.holdings(ROSTER).get(childId);
    if (row?.kind !== "spawned") {
        return compose();
    }
    const stop = new AbortController();
    const externalAbort = (): void => stop.abort();
    signal?.addEventListener("abort", externalAbort, { once: true });
    STOPS.set(childId, stop);
    let waiting = false;
    const now = options.now ?? Date.now;
    const retryMs = options.retryMs ?? RETRY_MS;
    const began = now();
    try {
        // allow(product-polling): the first in line retries on `retryMs`, since free space on a volume changes with no event; the disk watch's moves and the line's own wake it sooner, and the rest of the line waits on the line alone.
        for (;;) {
            if (stop.signal.aborted) {
                throw new DOMException("The child start was cancelled.", "AbortError");
            }
            if (waiting && !firstInLine(childId)) {
                await pause(stop.signal, undefined);
                continue;
            }
            const attempt = await attemptCompose(compose);
            if ("value" in attempt) {
                if (waiting) {
                    note(services, childId, "running", "");
                }
                return attempt.value;
            }
            await waitForRoom(services, childId, stop.signal, began, attempt.refusal, waiting, now, retryMs);
            waiting = true;
        }
    } finally {
        signal?.removeEventListener("abort", externalAbort);
        if (STOPS.get(childId) === stop) {
            STOPS.delete(childId);
        }
        leave(services, childId);
    }
};

export const resetChildDiskRoomLineForTest = (): void => {
    LINE.length = 0;
    STOPS.clear();
    WAKES.clear();
    unhearDiskIfEmpty();
};
