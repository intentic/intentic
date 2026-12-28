import { randomUUID } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import { SEND_KEPT_MS, type SendJob } from "@intentic/sandbox-contract/schemas/sends";
import { ORPCError } from "@orpc/server";
import { holdWork } from "../seams/restart/work-holds.js";

/* SENDS UNDER WAY (2026-12-28): each a job of one person's, in memory. It outlives the tab that asked for it and not the
 * daemon, so while one runs the machine stays awake and an update waits, as for any work (seams/restart/work-holds.ts). */

/** What a send says of itself as it goes. */
export interface SendProgress {
    readonly signal: AbortSignal;
    /** How long all of it is, once that is known. */
    readonly sized: (total: number) => void;
    readonly moved: (bytes: number) => void;
    readonly named: (names: readonly string[]) => void;
}

export type SendEnd = Pick<SendJob, "paths" | "message">;

/** Why a send did not go, in words the person reads; anything else thrown is a fault, and logged. */
export class SendFailed extends Error {}

export interface Sends {
    readonly start: (actor: string, names: readonly string[], work: (progress: SendProgress) => Promise<SendEnd>) => SendJob;
    /** One person's, newest first: those under way, and those ended a while ago. */
    readonly list: (actor: string) => SendJob[];
    /** False where that person has no such send. */
    readonly stop: (actor: string, id: string) => boolean;
}

interface Held {
    readonly actor: string;
    readonly stopping: AbortController;
    job: SendJob;
}

interface SendsDeps {
    readonly now: () => number;
    readonly changed: () => void;
    readonly failed: (error: unknown) => void;
}

const said = (error: unknown): string | undefined =>
    error instanceof SendFailed || error instanceof ORPCError
        ? errorMessage(error).slice(0, 500)
        : (error as NodeJS.ErrnoException | undefined)?.code === "ENOSPC"
          ? "There is not enough free disk space in this sandbox."
          : undefined;

export const createSends = ({ now, changed, failed }: SendsDeps): Sends => {
    const jobs = new Map<string, Held>();
    const change = (held: Held, to: Partial<SendJob>): void => {
        held.job = { ...held.job, ...to };
        changed();
    };
    const forgetOld = (): void => {
        for (const [id, { job }] of jobs) {
            if (job.endedAt !== undefined && now() - job.endedAt > SEND_KEPT_MS) {
                jobs.delete(id);
            }
        }
    };
    const run = async (held: Held, work: (progress: SendProgress) => Promise<SendEnd>): Promise<void> => {
        const release = holdWork("Files", "sending files");
        const { signal } = held.stopping;
        try {
            const end = await work({
                signal,
                sized: (totalBytes) => change(held, { totalBytes }),
                moved: (sentBytes) => change(held, { sentBytes }),
                named: (names) => change(held, { names: [...names] }),
            });
            change(held, { ...end, state: "sent", endedAt: now(), sentBytes: held.job.totalBytes ?? held.job.sentBytes });
        } catch (error) {
            const words = said(error);
            if (words === undefined && !signal.aborted) {
                failed(error);
            }
            change(
                held,
                signal.aborted
                    ? { state: "stopped", endedAt: now() }
                    : { state: "failed", endedAt: now(), error: words ?? "Something went wrong while sending. Try again." },
            );
        } finally {
            release();
        }
    };
    return {
        start: (actor, names, work) => {
            forgetOld();
            const held: Held = {
                actor,
                stopping: new AbortController(),
                job: { id: randomUUID(), state: "sending", names: [...names], sentBytes: 0, startedAt: now() },
            };
            jobs.set(held.job.id, held);
            changed();
            void run(held, work);
            return held.job;
        },
        list: (actor) => {
            forgetOld();
            return [...jobs.values()]
                .filter((held) => held.actor === actor)
                .map(({ job }) => job)
                .toSorted((a, b) => b.startedAt - a.startedAt);
        },
        stop: (actor, id) => {
            const held = jobs.get(id);
            if (held?.actor !== actor) {
                return false;
            }
            if (held.job.state === "sending") {
                held.stopping.abort();
            }
            return true;
        },
    };
};
