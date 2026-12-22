import { ancestryOf, CatalogAnswerSchema, DeliverAnswerSchema, deliverySubject, type Json, RefusalSchema, solvePow } from "@intentic/network-protocol";
import { z } from "zod";
import { doorAt, type Holder, inboxesOf, readDoor } from "./authors.js";
import type { NodeNet, PostAnswer } from "./node-net.js";
import type { NodeQueue, OutboxRow } from "./node-queue.js";
import type { NodeStore } from "./node-store.js";
import type { SelfAuthor } from "./self.js";

/* DELIVERIES OF THIS AUTHOR'S ENVELOPES TO THE AUTHORS THEY CONCERN (publishing.ts says whom), as notifies were in
   intentic-network/2 but kept until they land: each is a row of the outbox, tried at its time. A try goes to the
   recipient's shelters, as its `Person/self` held here lists them, or to its own node (a locator proven here) when it
   lists none, and posts `deliver` with the envelope, the statements of this author's key set that read its signer in
   from the inception (`ancestryOf`, at most 32), and the proof of work the holder's catalog asks for. Then:
   - 200: done;
   - 429 or 503: tried again when its Retry-After says, else on the backoff;
   - 404: tried again a few times (a shelter that does not know the author yet), then given up;
   - any other refusal: given up, with the holder's words;
   - a network error or a 5xx: tried again on the backoff, doubling from 30 seconds to six hours.
   A delivery still not landed after 20 tries or seven days is given up. */

const BATCH = 16;
const BACKOFF_FIRST_MS = 30_000;
const BACKOFF_MAX_MS = 6 * 60 * 60_000;
const TRIES_MAX = 20;
const AGE_MAX_MS = 7 * 24 * 60 * 60_000;
const NOT_FOUND_TRIES = 3;
// A holder asking more work than this is asking more than a delivery is worth.
const POW_BITS_MAX = 22;
const TICK_MAX_MS = 60_000;
const TRY_DEADLINE_MS = 60_000;

export interface OutboxDeps {
    readonly store: NodeStore;
    readonly queue: NodeQueue;
    readonly self: SelfAuthor;
    readonly net: NodeNet;
    readonly now: () => number;
    readonly log: (message: string) => void;
}

type Tried = { readonly done: true; readonly outcome: string; readonly error?: string | undefined } | { readonly done: false; readonly error: string; readonly retryAfterMs?: number | undefined };

const backoffMs = (attempts: number): number => Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.min(attempts, 20));
const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));

// What a holder's answer to a delivery came to.
const triedBy = (row: OutboxRow, holder: Holder, answer: PostAnswer): Tried => {
    const words = `${holder.url}: ${RefusalSchema.safeParse(answer.body).data?.error ?? `HTTP ${answer.status}`}`;
    if (answer.status === 200 && DeliverAnswerSchema.safeParse(answer.body).success) {
        return { done: true, outcome: `delivered to ${holder.url}` };
    }
    if (answer.status === 429 || answer.status === 503) {
        return { done: false, error: words, retryAfterMs: answer.retryAfterMs };
    }
    const final = answer.status === 404 ? row.attempts + 1 >= NOT_FOUND_TRIES : answer.status >= 400 && answer.status < 500;
    return final ? { done: true, outcome: `refused`, error: words } : { done: false, error: words };
};

// One try at one holder: the work its catalog asks for, then the delivery.
const tryHolder = async (deps: OutboxDeps, row: OutboxRow, holder: Holder, signal: AbortSignal): Promise<Tried> => {
    const held = deps.store.held(row.envelope);
    if (held?.envelope === undefined) {
        return { done: true, outcome: `dropped`, error: `the envelope's content was dropped before it was delivered (a DeleteAction or a later version took it); only its husk is left` };
    }
    const catalog = await readDoor(deps.net, holder, `catalog`, {}, CatalogAnswerSchema, signal);
    if (!catalog.ok) {
        return { done: false, error: catalog.reason };
    }
    const bits = catalog.value.page.catalog.pow?.deliver ?? 0;
    if (bits > POW_BITS_MAX) {
        return { done: true, outcome: `refused`, error: `${holder.url} asks ${bits} bits of work for a delivery, more than this node does` };
    }
    const self = await deps.self.ensure();
    const pow = solvePow(deliverySubject({ holder: catalog.value.page.catalog.holder, to: row.recipient, id: row.envelope }), bits);
    const body = asJson({ to: row.recipient, envelope: held.envelope, statements: ancestryOf(self.set, held.envelope.head.signer) ?? self.ancestry, pow });
    const answer = await deps.net.post(holder.host, doorAt(holder, `deliver`), body, signal).catch((error: Error) => error);
    return answer instanceof Error ? { done: false, error: `${holder.url} did not answer: ${answer.message}` } : triedBy(row, holder, answer);
};

// A try's outcome kept: done, given up, or due again.
const settle = (deps: OutboxDeps, row: OutboxRow, tried: Tried): void => {
    const { queue } = deps;
    const now = deps.now();
    if (tried.done) {
        queue.settleDelivery(row.id, { done: true, at: now, outcome: tried.outcome, error: tried.error });
        return;
    }
    if (row.attempts + 1 >= TRIES_MAX || now - row.createdAt >= AGE_MAX_MS) {
        queue.settleDelivery(row.id, { done: true, at: now, outcome: `gave up`, error: tried.error });
        deps.log(`intentic-network/4: gave up delivering ${row.envelope} to ${row.recipient}: ${tried.error}`);
        return;
    }
    queue.settleDelivery(row.id, { done: false, nextAt: now + (tried.retryAfterMs ?? backoffMs(row.attempts)), error: tried.error });
};


export const createOutbox = (deps: OutboxDeps) => {
    const { store, queue } = deps;
    let running: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = true;

    // One delivery tried at the recipient's inboxes in order, until one takes or refuses it.
    const tryRow = async (row: OutboxRow): Promise<Tried> => {
        const inboxes = inboxesOf(store, row.recipient);
        if (inboxes.length === 0) {
            return { done: false, error: `no address is known for ${row.recipient}: this node holds neither shelters from its profile nor a host proven to be its node` };
        }
        const errors: string[] = [];
        let retryAfterMs: number | undefined;
        for (const holder of inboxes) {
            const tried = await tryHolder(deps, row, holder, AbortSignal.timeout(TRY_DEADLINE_MS)).catch((error: Error): Tried => ({ done: false, error: error.message }));
            if (tried.done) {
                return tried;
            }
            errors.push(tried.error);
            retryAfterMs = tried.retryAfterMs ?? retryAfterMs;
        }
        return { done: false, error: errors.join(`; `), retryAfterMs };
    };

    // Every delivery due now, tried once.
    const runOnce = async (): Promise<void> => {
        for (const row of queue.due(deps.now(), BATCH)) {
            settle(deps, row, await tryRow(row));
        }
    };

    const schedule = (): void => {
        if (stopped) {
            return;
        }
        clearTimeout(timer);
        // An empty outbox waits for `enqueue`, its only writer, which runs a pass at once.
        const next = queue.nextDue();
        if (next === undefined) {
            return;
        }
        // allow(product-polling): a waiting delivery's time is looked at again at most a minute apart, so a sandbox
        // sleep or a clock change does not leave it long past due; nothing is armed while the outbox is empty.
        timer = setTimeout(() => void run(), Math.min(TICK_MAX_MS, Math.max(1000, next - deps.now())));
        timer.unref?.();
    };

    // One pass at a time; the next is scheduled for when the earliest delivery waits.
    const run = (): Promise<void> => {
        running ??= runOnce()
            .catch((error: Error) => deps.log(`intentic-network/4: the outbox stopped a pass: ${error.message}`))
            .finally(() => {
                running = undefined;
                schedule();
            });
        return running;
    };

    return {
        // An envelope to deliver to each of these authors, tried at once.
        enqueue: (envelope: string, recipients: readonly string[]): void => {
            for (const recipient of recipients) {
                queue.enqueue(envelope, recipient, deps.now());
            }
            if (!stopped) {
                void run();
            }
        },
        run,
        start: (): void => {
            stopped = false;
            schedule();
        },
        stop: (): void => {
            stopped = true;
            clearTimeout(timer);
        },
        // The pass running now, settled.
        idle: async (): Promise<void> => {
            await running;
        },
    };
};
