import { parseJsonOr } from "@intentic/base/json";
import { chunksOf } from "@intentic/base/web-stream";
import { rawRouteUrl } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import { confirmsSession, fingerprintOf, openSession, type S2sKeySetV2, type SessionKey } from "@intentic/sandbox-contract/s2s";
import {
    S2S_SESSION_HEADER,
    type S2sCopyAsk,
    type S2sCopySessionOpen,
    type S2sPublicKeysV2,
    S2sPublicKeysV2Schema,
    S2sRefusalSchema,
    S2sSessionAnswerSchema,
    SandboxIdentitySchema,
} from "@intentic/sandbox-contract/schemas/s2s";
import { CopySourceSchema } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { z } from "zod";
import type { S2sIdentity } from "../../../s2s/identity/s2s-identity.js";
import { type CopyThreads, CopyThreadError, type TakeProgress } from "../threads/copy-threads.js";
import { answeringOf, CopyRefusal, type CopyRoute, openedLines, sealAsk } from "../wire/asks.js";
import { StreamBrokenError } from "../wire/frames.js";
import type { CopyOfferWord } from "../words.js";
import type { FileToTake, OddFile } from "./take-files.js";

/* THE WAY TO THE SANDBOX COPIED FROM, the caller's half of its door (source/copy-door.ts). A session is opened when one is
 * first needed and again when the far side no longer knows it. What goes wrong is one of three things, which is all a copy
 * decides on: it does not answer now (`SourceSilentError`: wait), it says no (`CopyRefusal`), or this side's own disk. */

/** What a copy keeps to reach its source for as long as it runs. No secret: the ticket is good for this sandbox's key alone. */
export const LinkSchema = z.object({
    host: z.string(),
    ticket: z.string(),
    // The key the ticket is good for, which this sandbox keeps after making a newer one.
    ours: z.string(),
    // The source's, held to the fingerprint the offer named; it too opens what is sealed to a key it replaced.
    keys: S2sPublicKeysV2Schema,
    from: CopySourceSchema,
});
export type Link = z.infer<typeof LinkSchema>;

/** The source does not answer now: asleep, offline, restarting, or the line dropped. */
export class SourceSilentError extends Error {
    constructor(why: string) {
        super(why);
        this.name = "SourceSilentError";
    }
}

export interface CopyLink {
    // An answer's lines, each as it comes.
    readonly lines: (ask: Exclude<S2sCopyAsk, { ask: "bytes" }>, signal: AbortSignal) => AsyncGenerator<unknown, void>;
    // Files of a packed tree, written below `root` on a copy thread.
    readonly take: (
        from: { readonly pack: string; readonly tree: number },
        files: readonly FileToTake[],
        root: string,
        signal: AbortSignal,
        onProgress: (progress: TakeProgress) => void,
    ) => Promise<readonly OddFile[]>;
}

export interface LinkDeps {
    readonly identity: () => Pick<S2sIdentity, "openWith" | "document">;
    readonly urlOf: (host: string) => string;
    readonly hostProblem: (host: string) => string | undefined;
    readonly fetchIdentity: (host: string) => Promise<{ readonly ok: true; readonly body: unknown } | { readonly ok: false }>;
    readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
    readonly threads: Pick<CopyThreads, "take">;
    readonly now: () => number;
}

const OPEN_MS = 20_000;
// The far side says something every ten seconds even when it has nothing to say.
const QUIET_MS = 45_000;
const REOPEN_MARGIN_MS = 60_000;

interface Session {
    readonly id: string;
    readonly key: SessionKey;
    readonly expiresAt: number;
}

// The session is not known over there any more: a new one, once.
class SessionLost extends Error {}

const refusalIn = (status: number, text: string): Error => {
    const refusal = S2sRefusalSchema.safeParse(parseJsonOr(text, undefined));
    if (!refusal.success) {
        // Whatever stands before a sandbox that is away, or a daemon that is starting.
        return new SourceSilentError(`it answered ${status}`);
    }
    if (refusal.data.code === "session") {
        return new SessionLost();
    }
    // What the door says of bytes whose pack it let go (source/copy-door.ts).
    return new CopyRefusal(refusal.data.error, refusal.data.code === "task" ? "gone" : "refused");
};

/** The source an offer names, its keys fetched and held to the fingerprint in the offer. */
export const linkFrom = async (deps: Pick<LinkDeps, "hostProblem" | "fetchIdentity">, offer: CopyOfferWord): Promise<Link> => {
    const problem = deps.hostProblem(offer.host);
    if (problem !== undefined) {
        throw new CopyRefusal(`${offer.host} is no address this sandbox can reach: ${problem}.`);
    }
    const fetched = await deps.fetchIdentity(offer.host);
    if (!fetched.ok) {
        throw new SourceSilentError("its identity could not be fetched");
    }
    const document = SandboxIdentitySchema.safeParse(fetched.body).data;
    if (document?.v !== 2 || fingerprintOf(document.keys) !== offer.fingerprint) {
        throw new CopyRefusal("The sandbox at that address is not the one that made the offer.");
    }
    const { sandboxId, name } = offer;
    return {
        host: offer.host,
        ticket: offer.ticket,
        ours: offer.for,
        keys: document.keys as S2sPublicKeysV2,
        from: { ...(sandboxId === undefined ? {} : { sandboxId }), name },
    };
};

export const createLink = (deps: LinkDeps, link: Link): CopyLink => {
    let session: Promise<Session> | undefined;

    const keysOf = async (): Promise<S2sKeySetV2> => {
        const ours = (await deps.identity().openWith()).find((keys): keys is S2sKeySetV2 => keys.v === 2 && keys.fingerprint === link.ours);
        if (ours === undefined) {
            throw new CopyRefusal("This sandbox has a new identity since the offer was made. Ask for a new one.");
        }
        return ours;
    };

    // The network's own failures as the one thing they mean here; ending the copy stays what it is.
    const reached = async <T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> => {
        try {
            return await work();
        } catch (error) {
            signal?.throwIfAborted();
            if (error instanceof CopyRefusal || error instanceof SessionLost || error instanceof SourceSilentError) {
                throw error;
            }
            if (error instanceof StreamBrokenError && error.how === "forged") {
                throw error;
            }
            throw new SourceSilentError(error instanceof Error ? error.message : "no answer");
        }
    };

    const opened = async (): Promise<Session> => {
        const [caller, document] = [await keysOf(), await deps.identity().document()];
        const { request, key } = openSession({ from: document.host, to: link.host, caller, callee: link.keys, now: deps.now() });
        const body: S2sCopySessionOpen = { ticket: link.ticket, keys: caller.public, open: request };
        return await reached(undefined, async () => {
            const response = await deps.fetch(`${deps.urlOf(link.host)}${rawRouteUrl("POST /s2s/copy/session")}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
                redirect: "error",
                signal: AbortSignal.timeout(OPEN_MS),
            });
            const text = await response.text();
            if (response.status !== 200) {
                throw refusalIn(response.status, text);
            }
            const answer = S2sSessionAnswerSchema.safeParse(parseJsonOr(text, undefined));
            if (!answer.success || !confirmsSession(key, answer.data.session, answer.data.confirm)) {
                throw new CopyRefusal("The sandbox at that address did not prove it is the one that made the offer.");
            }
            return { id: answer.data.session, key, expiresAt: answer.data.expiresAt };
        });
    };

    const sessionNow = async (): Promise<Session> => {
        const held = await session?.catch(() => undefined);
        if (held !== undefined && held.expiresAt - deps.now() > REOPEN_MARGIN_MS) {
            return held;
        }
        // Several asks find it gone at once; one of them opens the next.
        const opening = opened();
        session = opening;
        return await opening;
    };

    // Asked on the session there is, and once more on a new one when the far side does not know it.
    const onSession = async <T>(work: (session: Session) => Promise<T>): Promise<T> => {
        const held = await sessionNow();
        try {
            return await work(held);
        } catch (error) {
            if (!(error instanceof SessionLost)) {
                throw error;
            }
            if ((await session?.catch(() => undefined)) === held) {
                session = undefined;
            }
            return await work(await sessionNow()).catch((again: unknown) => {
                throw again instanceof SessionLost ? new SourceSilentError("it keeps losing the session") : again;
            });
        }
    };

    const sealedFor = (held: Session, route: CopyRoute, ask: S2sCopyAsk) => {
        const context = { session: held.id, route };
        const sealed = sealAsk(held.key, context, ask, deps.now());
        return {
            url: `${deps.urlOf(link.host)}${route === "ask" ? rawRouteUrl("POST /s2s/copy/ask") : rawRouteUrl("POST /s2s/copy/bytes")}`,
            headers: { [S2S_SESSION_HEADER]: held.id },
            body: JSON.stringify(sealed),
            session: held.key,
            answering: answeringOf(context, sealed.nonce),
        };
    };

    return {
        async *lines(ask, signal) {
            const quiet = new AbortController();
            const timer = setTimeout(() => quiet.abort(new Error("nothing arrived for a while")), QUIET_MS);
            const either = AbortSignal.any([signal, quiet.signal]);
            try {
                const answer = await onSession(async (held) => {
                    const { url, headers, body, session: key, answering } = sealedFor(held, "ask", ask);
                    return await reached(signal, async () => {
                        const response = await deps.fetch(url, {
                            method: "POST",
                            headers: { "content-type": "application/json", ...headers },
                            body,
                            redirect: "error",
                            signal: either,
                        });
                        if (response.status !== 200 || response.body === null) {
                            throw refusalIn(response.status, await response.text());
                        }
                        return { body: response.body, key, answering };
                    });
                });
                const heard = async function* (): AsyncGenerator<Uint8Array> {
                    for await (const chunk of chunksOf(answer.body)) {
                        timer.refresh();
                        yield chunk;
                    }
                };
                const lines = openedLines(heard(), answer.key, answer.answering);
                try {
                    for (;;) {
                        const step = await reached(signal, async () => await lines.next());
                        if (step.done === true) {
                            return;
                        }
                        yield step.value;
                    }
                } finally {
                    await lines.return().catch(() => undefined);
                }
            } finally {
                clearTimeout(timer);
            }
        },
        take: async ({ pack, tree }, files, root, signal, onProgress) =>
            await onSession(async (held) => {
                const want = files.map(({ n, from, length }): [number] | [number, number, number] =>
                    from === undefined || length === undefined ? [n] : [n, from, length],
                );
                const asked = sealedFor(held, "bytes", { ask: "bytes", pack, tree, want });
                try {
                    const result = await deps.threads.take({ ...asked, root, files, quietMs: QUIET_MS }, signal, onProgress);
                    if ("odd" in result) {
                        return result.odd;
                    }
                    throw refusalIn(result.status, result.text);
                } catch (error) {
                    signal.throwIfAborted();
                    if (error instanceof CopyThreadError && error.how !== "disk") {
                        throw error.how === "forged" ? new StreamBrokenError("forged") : new SourceSilentError(error.message);
                    }
                    throw error;
                }
            }),
    };
};

/** The whole answer of an ask that is one line. */
export const oneLine = async <T>(link: CopyLink, ask: Parameters<CopyLink["lines"]>[0], schema: z.ZodType<T>, signal: AbortSignal): Promise<T> => {
    let first: T | undefined;
    for await (const line of link.lines(ask, signal)) {
        first ??= schema.safeParse(line).data;
    }
    if (first === undefined) {
        throw new CopyRefusal("The other sandbox answered something this one does not understand. Update both.");
    }
    return first;
};
