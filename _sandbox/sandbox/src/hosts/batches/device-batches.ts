import { randomBytes } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import type { DeviceBatch, DeviceBatchAsk, DeviceBatchLine } from "@intentic/sandbox-contract/schemas/device-batches";
import type { DeviceFlowLine, DeviceSandboxFlow } from "@intentic/sandbox-contract/schemas/devices";

/* ONE VERB OVER SEVERAL SANDBOXES ON ONE COMPUTER, RUN HERE (2026-12-16, deviceBatches.*). The device page's batch bar
used to send each sandbox's op itself, one after another, so a closed tab stopped the batch after the sandbox under way.
The batch runs here now: each sandbox's op in turn, exactly as `system.manageDeviceSandbox` relays it, a refusal named
and the rest gone on with. Each batch is kept with every line it has said, so a reloaded page, another window, or the
page that started it after its stream dropped, follows it again from its start (`follow`), and finds it to follow by
asking which are running (`running`). One batch per computer at a time: every op goes through that computer's one door,
and two batches over it would race each other's sandboxes. An ended batch stays to be followed for a few minutes. */

/** How long an ended batch is kept, so a follower whose stream dropped near the end still hears how it ended. */
const KEEP_ENDED_MS = 5 * 60_000;

export interface DeviceBatchDeps {
    /** One sandbox's op through the computer's door (device-reports.ts `manageDeviceSandbox`). */
    readonly runFlow: (id: string, flow: DeviceSandboxFlow) => AsyncGenerator<DeviceFlowLine>;
    /** The sandbox serving this daemon, by slug: a batch never acts on it, since its op would end the batch with it. */
    readonly selfSlug: () => string | undefined;
    readonly now?: () => number;
    readonly batchId?: () => string;
    readonly keepEndedMs?: number;
}

export interface DeviceBatches {
    /** Starts a batch and answers its stream; another already running on that computer is answered with one `error`. */
    readonly start: (ask: DeviceBatchAsk) => AsyncGenerator<DeviceBatchLine>;
    /** Every batch still running. */
    readonly running: () => readonly DeviceBatch[];
    /** One batch's stream from its start, or undefined for one never run here or ended longer ago than it is kept. */
    readonly follow: (batchId: string) => AsyncGenerator<DeviceBatchLine> | undefined;
}

interface Held {
    readonly batch: DeviceBatch;
    readonly lines: DeviceBatchLine[];
    ended: boolean;
    readonly waiting: Set<() => void>;
}

/** How one sandbox's op ended: its result's sentence, or the refusal's. */
type Ended = { readonly settled: true; readonly message: string } | { readonly settled: false; readonly message: string };

// Reads one op's stream to its terminal line. A stream that ends without one lost the machine before it said how it went:
// that sandbox is refused with that said, since nobody here can tell whether its op took.
const runOne = async (deps: DeviceBatchDeps, ask: DeviceBatchAsk, slug: string): Promise<Ended> => {
    if (slug === deps.selfSlug()) {
        return { settled: false, message: `${slug} is the sandbox running this batch, so a batch does not ${ask.op} it: use its own row.` };
    }
    try {
        for await (const line of deps.runFlow(ask.id, { op: ask.op, slug })) {
            if (line.kind === "result") {
                return { settled: true, message: line.message };
            }
            if (line.kind === "error") {
                return { settled: false, message: line.message };
            }
        }
    } catch (error) {
        return { settled: false, message: errorMessage(error) };
    }
    return { settled: false, message: `${ask.id} stopped answering before it said how the ${ask.op} went.` };
};

// The lines held so far, then each as it is said, until the batch has ended and every line has gone out.
async function* replay(held: Held): AsyncGenerator<DeviceBatchLine> {
    let next = 0;
    for (;;) {
        const line = held.lines[next];
        if (line !== undefined) {
            next += 1;
            yield line;
            continue;
        }
        if (held.ended) {
            return;
        }
        await new Promise<void>((resolve) => {
            held.waiting.add(resolve);
        });
    }
}

async function* refusedWith(message: string): AsyncGenerator<DeviceBatchLine> {
    yield { kind: "error", message };
}

const opWords = (batch: DeviceBatch): string => `${batch.op} of ${batch.slugs.length} sandbox${batch.slugs.length === 1 ? "" : "es"}`;

export const createDeviceBatches = (deps: DeviceBatchDeps): DeviceBatches => {
    const now = deps.now ?? Date.now;
    const held = new Map<string, Held>();

    // Wakes every follower waiting for the next line, or for the end.
    const wake = (batch: Held): void => {
        const waiting = [...batch.waiting];
        batch.waiting.clear();
        for (const resolve of waiting) {
            resolve();
        }
    };
    const say = (batch: Held, line: DeviceBatchLine): void => {
        batch.lines.push(line);
        wake(batch);
    };
    const end = (batch: Held): void => {
        batch.ended = true;
        wake(batch);
    };

    const run = async (batch: Held): Promise<void> => {
        const settled: string[] = [];
        const refused: { slug: string; message: string }[] = [];
        const { slugs } = batch.batch;
        // One at a time: every op goes through the one door, and an update's restart is minutes of the machine's attention.
        for (const [index, slug] of slugs.entries()) {
            say(batch, { kind: "started", slug, index, count: slugs.length });
            const ended = await runOne(deps, batch.batch, slug);
            if (ended.settled) {
                settled.push(slug);
                say(batch, { kind: "settled", slug, message: ended.message });
            } else {
                refused.push({ slug, message: ended.message });
                say(batch, { kind: "refused", slug, message: ended.message });
            }
        }
        say(batch, { kind: "done", settled, refused });
    };

    return {
        start: (ask) => {
            const busy = [...held.values()].find((each) => !each.ended && each.batch.id === ask.id);
            if (busy !== undefined) {
                return refusedWith(`${ask.id} is already running a batch (${opWords(busy.batch)}): it goes on to its end first.`);
            }
            const batch: Held = {
                batch: {
                    batchId: deps.batchId?.() ?? randomBytes(8).toString("hex"),
                    id: ask.id,
                    op: ask.op,
                    // Each sandbox once, in the order asked.
                    slugs: [...new Set(ask.slugs)],
                    startedAt: now(),
                },
                lines: [],
                ended: false,
                waiting: new Set(),
            };
            held.set(batch.batch.batchId, batch);
            say(batch, { kind: "begun", batch: batch.batch });
            void run(batch)
                .catch((cause: unknown) => say(batch, { kind: "error", message: errorMessage(cause) }))
                .finally(() => {
                    end(batch);
                    // allow(product-polling): one timer per ended batch, which forgets it once nobody can still be following it
                    setTimeout(() => held.delete(batch.batch.batchId), deps.keepEndedMs ?? KEEP_ENDED_MS).unref();
                });
            return replay(batch);
        },
        running: () => [...held.values()].filter((each) => !each.ended).map((each) => each.batch),
        follow: (batchId) => {
            const batch = held.get(batchId);
            return batch === undefined ? undefined : replay(batch);
        },
    };
};
