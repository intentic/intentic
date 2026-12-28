import { sleep } from "@intentic/base/async";
import type { SendJob } from "@intentic/sandbox-contract/schemas/sends";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { nextRuntimeChange, pushesDomain } from "../../client/sandbox/daemon/runtimePushes";
import { type ProcedureInput, sandboxRpc } from "../../client/sandbox/sandboxRpc";

// A SEND THE SANDBOX CARRIES, FOLLOWED TO ITS END. The sandbox on screen says whenever one moves; another one is asked,
// since only the sandbox on screen has this window's ear.

const ASKED_EVERY_MS = 2_000;
// A frame missed without a reconnect to say so.
const HEARD_WITHIN_MS = 20_000;

/** Follows job `id` of sandbox `at` until it is over, handing `moved` each look at it. Undefined once that sandbox no longer knows it: it restarted. */
export const followSend = async (at: string, id: string, moved: (job: SendJob) => void): Promise<SendJob | undefined> => {
    for (;;) {
        const over = new AbortController();
        // Listened for before the read, so what moves between the two is not missed.
        const frame = nextRuntimeChange(`downloads`, over.signal);
        // out of reach for a moment: it is asked again.
        const listed = await sandboxRpc.sends.list(undefined, { context: { at, background: true } }).catch(() => undefined);
        if (listed !== undefined) {
            const job = listed.sends.find((send) => send.id === id);
            if (job === undefined || job.state !== `sending`) {
                over.abort();
                return job;
            }
            moved(job);
        }
        const heard = at === activeSandboxId.value && pushesDomain(`downloads`);
        // allow(product-polling): only while a send of this window is under way, and by the clock alone where the sandbox carrying it is not on screen
        await Promise.race([...(heard ? [frame] : []), sleep(heard ? HEARD_WITHIN_MS : ASKED_EVERY_MS, { signal: over.signal })]);
        over.abort();
    }
};

/** Stops job `id` of sandbox `at`; what has not landed is dropped. */
export const stopJob = async (at: string, id: string): Promise<void> => {
    // Over already, or its sandbox out of reach: whoever follows it hears which.
    await sandboxRpc.sends.stop({ id }, { context: { at } }).catch(() => undefined);
};

/** Has sandbox `at` send `input`, and follows that to its end. `signal` stops it, one whose start is still being answered too. */
export const carrySend = async (
    at: string,
    input: ProcedureInput<`sends.start`>,
    { moved = () => undefined, signal }: { readonly moved?: (job: SendJob) => void; readonly signal?: AbortSignal } = {},
): Promise<SendJob | undefined> => {
    const { id } = await sandboxRpc.sends.start(input, { context: { at } });
    const stop = (): void => void stopJob(at, id);
    signal?.addEventListener(`abort`, stop, { once: true });
    if (signal?.aborted === true) {
        stop();
    }
    return followSend(at, id, moved);
};

/** 0 to 100, once the sandbox knows how much there is. */
export const sentPercent = ({ sentBytes, totalBytes }: Pick<SendJob, `sentBytes` | `totalBytes`>): number | undefined =>
    totalBytes === undefined ? undefined : totalBytes === 0 ? 100 : Math.min(100, (sentBytes / totalBytes) * 100);
