import { audioContract } from "@intentic/sandbox-contract/contracts/audio.contract";
import type { AudioWatchFrame } from "@intentic/sandbox-contract/schemas/audio-sessions";
import type { AuditActor } from "@intentic/sandbox-contract/schemas/audit";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { actorOfCaller } from "../../audit/audit-actor.js";
import type { Services } from "../../composition.js";
import { AudioRefused } from "./audio-broker.js";
import type { ListeningSessions } from "./listening.js";

/* The editor's `audio.*` procedures (contracts/audio.contract.ts), over the broker's listing (audio-broker.ts) and the
   listening sessions (listening.ts). Seeing what is heard and stopping it are anyone's who sees the sandbox; starting a
   session and reading its transcript are the owner's or a maintainer's (the routes' floor), and a person's: a program's
   credential never reaches them, and an agent starts and reads one through its `audio` tools instead. A daemon without auth has one person, the owner. */

type AudioRoutesServices = Pick<Services, "auth" | "audio" | "listening">;

const STATUS = { 400: "BAD_REQUEST", 403: "FORBIDDEN", 404: "NOT_FOUND", 409: "CONFLICT" } as const satisfies Record<AudioRefused["status"], string>;

// A refusal the broker or the sessions worded, as the route's answer; anything else is a fault and goes through as one.
const answered = async <T>(work: Promise<T>): Promise<T> => {
    try {
        return await work;
    } catch (error) {
        if (error instanceof AudioRefused) {
            throw new ORPCError(STATUS[error.status], { message: error.message });
        }
        throw error;
    }
};

const personOf = (services: AudioRoutesServices, context: OrpcContext): AuditActor => {
    if (services.auth !== undefined && context.identity === undefined) {
        throw new ORPCError("FORBIDDEN", { message: "A listening session is started by a person; an agent starts one with its `audio` tools." });
    }
    return actorOfCaller(context.identity, context.principal);
};

/**
 * Every session and every source heard now: once as it starts, then again after each change, until `signal` ends it. A
 * burst of changes while a frame is being read is one frame.
 */
export async function* audioWatchFrames(listening: Pick<ListeningSessions, "list" | "live" | "subscribe">, signal: AbortSignal | undefined): AsyncGenerator<AudioWatchFrame> {
    let dirty = true;
    let wake: (() => void) | undefined;
    const poke = (): void => {
        const waiting = wake;
        wake = undefined;
        waiting?.();
    };
    const unsubscribe = listening.subscribe(() => {
        dirty = true;
        poke();
    });
    // Released on the abort too: a consumer that stopped reading leaves this suspended at `yield`, where `finally` waits.
    const stop = (): void => {
        unsubscribe();
        poke();
    };
    signal?.addEventListener("abort", stop, { once: true });
    try {
        for (;;) {
            if (signal?.aborted === true) {
                return;
            }
            if (dirty) {
                dirty = false;
                yield { sessions: await listening.list(), live: listening.live() };
                continue;
            }
            await new Promise<void>((resolve) => {
                wake = resolve;
            });
        }
    } finally {
        signal?.removeEventListener("abort", stop);
        unsubscribe();
    }
}

export const createAudioRoutes = (services: AudioRoutesServices) => {
    const i = implement(audioContract).$context<OrpcContext>();
    return {
        sources: i.sources.handler(async () => ({ sources: await services.audio.sources() })),
        sessions: i.sessions.handler(async () => ({ sessions: await services.listening.list() })),
        start: i.start.handler(({ input, context }) => answered(services.listening.start(input, { actor: personOf(services, context) }))),
        // A read with no wait answers at once; one with a wait holds for the next words, and lets go when the editor does.
        transcript: i.transcript.handler(async ({ input, signal }) => {
            const { id, ...ask } = input;
            const read = await services.listening.read(id, ask, signal);
            if (read === undefined) {
                throw new ORPCError("NOT_FOUND", { message: `No listening session is called "${id}".` });
            }
            return read;
        }),
        stop: i.stop.handler(async ({ input, context }) => {
            const session = await services.listening.stop(input.id, "asked", actorOfCaller(context.identity, context.principal));
            if (session === undefined) {
                throw new ORPCError("NOT_FOUND", { message: `No listening session is called "${input.id}".` });
            }
            return session;
        }),
        watch: i.watch.handler(async function* ({ signal }) {
            yield* audioWatchFrames(services.listening, signal);
        }),
    };
};
