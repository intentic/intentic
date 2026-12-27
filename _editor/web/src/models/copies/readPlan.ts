import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { CopyPlan, CopySource } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { sandboxRpc } from "../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../client/sandbox/useSandbox";
import { WAKE_FAST_RETRY_MS } from "../../client/sandbox/wake/wakeWindow";

// READING WHAT ANOTHER OF THE READER'S SANDBOXES HAS, done by this editor because it is the one party signed in to both
// (contracts/copies.contract.ts): this sandbox says who it is, the other one lets exactly it read, and this one reads. One
// press to the person; one that sleeps is woken first and waited for.

/** The calls a reading makes, here and on the other sandbox. */
export interface CopyCalls {
    readonly request: () => Promise<string>;
    readonly offerAt: (sandboxId: string, request: string) => Promise<string>;
    readonly plan: (offer: string, from: CopySource) => Promise<CopyPlan>;
    readonly wake: (sandboxId: string) => Promise<void>;
    readonly pause: (ms: number, signal: AbortSignal) => Promise<void>;
}

const { wake } = useSandbox();

/** The daemons' own. The offer lets sign-ins and keys go; whether they do is said with the press that starts a copy. */
export const daemonCopyCalls: CopyCalls = {
    request: async () => (await sandboxRpc.copies.request()).request,
    offerAt: async (sandboxId, request) => (await sandboxRpc.copies.offer({ request, credentials: true }, { context: { at: sandboxId } })).offer,
    plan: (offer, from) => sandboxRpc.copies.plan({ offer, from }),
    wake: (sandboxId) => wake(sandboxId, `retry`),
    pause: (ms, signal) => sleep(ms, { signal }),
};

/** The other sandbox runs a version from before copying. */
export class SourceTooOld extends Error {}

/** The other sandbox gave no answer: off, offline, or still on its way up after a wake. */
export class SourceSilent extends Error {}

/** This sandbox gave none: its own computer went offline meanwhile, which says nothing of the other one. */
export class HereSilent extends Error {}

/** Where a reading stands, for the one line that says so. */
export type ReadingStep = `waking` | `reading`;

const RETRY_MS = 2_000;

// The other side does not answer (yet), as against one that answered and refused.
const noAnswer = (error: unknown): boolean => !(error instanceof SandboxHttpError) || error.status >= 500;

const refusalOf = (error: unknown): unknown =>
    noAnswer(error)
        ? new SourceSilent(errorMessage(error), { cause: error })
        : error instanceof SandboxHttpError && error.status === 404
          ? new SourceTooOld(error.message, { cause: error })
          : error;

const fromHere = <T>(call: Promise<T>): Promise<T> =>
    call.catch((error: unknown) => {
        throw error instanceof SandboxHttpError ? error : new HereSilent(errorMessage(error), { cause: error });
    });

/**
 * Reads what `source` has and how it compares with here. `asleep`: the platform says it sleeps, so it is woken, and its
 * silence is waited out for as long as a wake takes.
 */
export const readPlan = async (
    calls: CopyCalls,
    source: { readonly id: string; readonly name: string; readonly asleep: boolean },
    signal: AbortSignal,
    step: (at: ReadingStep) => void,
    now: () => number = Date.now,
): Promise<CopyPlan> => {
    const request = await fromHere(calls.request());
    step(source.asleep ? `waking` : `reading`);
    const until = now() + (source.asleep ? WAKE_FAST_RETRY_MS : 0);
    if (source.asleep) {
        await calls.wake(source.id);
    }
    const offered = async (): Promise<string> => {
        try {
            return await calls.offerAt(source.id, request);
        } catch (error) {
            if (!noAnswer(error) || now() >= until || signal.aborted) {
                throw refusalOf(error);
            }
            await calls.pause(RETRY_MS, signal);
            // Given up meanwhile: the other sandbox is not asked to let anything go for nobody.
            signal.throwIfAborted();
            return offered();
        }
    };
    const offer = await offered();
    step(`reading`);
    return fromHere(calls.plan(offer, { sandboxId: source.id, name: source.name }));
};
