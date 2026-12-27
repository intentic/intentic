import { randomBytes } from "node:crypto";
import { jsonLinesOf } from "@intentic/base/json-lines";
import { parseJsonOr } from "@intentic/base/json";
import { canonicalBytes, fromBase64Url, type ReplayWindow, type SessionKey, toBase64Url } from "@intentic/sandbox-contract/s2s";
import { type S2sCopyAsk, S2sCopyAskSchema, type S2sCopyError, S2sCopyErrorSchema, type S2sCopySealed } from "@intentic/sandbox-contract/schemas/s2s";
import { nativeAead } from "../../../s2s/native-cipher.js";
import { BLOCK_BYTES, frameOpener, frameSealer, streamKey, streamSalt } from "./frames.js";

// ONE ASK AND ITS ANSWER between the two sandboxes of a copy: the ask sealed whole under the session's key, the answer a
// stream of frames under a key of its own (frames.ts), bound to that ask by its nonce. JSON lines here; a file's contents
// go by records.ts over the same frames.

export type CopyRoute = "ask" | "bytes";

// How far apart the two clocks may be. A PC started for the first time has often not set its clock yet, and what this
// bounds is only how long a used request is remembered against being replayed.
export const COPY_SKEW_MS = 15 * 60 * 1000;

export interface AskContext {
    readonly session: string;
    readonly route: CopyRoute;
}

const aadOf = ({ session, route }: AskContext, at: number, nonce: string): Uint8Array =>
    canonicalBytes({ v: "intentic-copy/1", session, route, at, nonce });

/** What an answer's key is bound to: the session, the route and the one ask. */
export const answeringOf = ({ session, route }: AskContext, nonce: string): string => `${session}\0${route}\0${nonce}`;

export const sealAsk = (key: SessionKey, context: AskContext, ask: S2sCopyAsk, now: number): S2sCopySealed => {
    const nonceBytes = randomBytes(12);
    const nonce = toBase64Url(nonceBytes);
    const body = nativeAead(key, nonceBytes, aadOf(context, now, nonce)).encrypt(Buffer.from(JSON.stringify(ask)));
    return { at: now, nonce, body: toBase64Url(body) };
};

export type AskOpened =
    { readonly ok: true; readonly ask: S2sCopyAsk } | { readonly ok: false; readonly why: "stale" | "replay" | "sealed" | "unknown" };

export const openAsk = (key: SessionKey, context: AskContext, sealed: S2sCopySealed, now: number, replay: ReplayWindow): AskOpened => {
    const nonce = fromBase64Url(sealed.nonce);
    const body = fromBase64Url(sealed.body);
    if (nonce?.length !== 12 || body === undefined) {
        return { ok: false, why: "sealed" };
    }
    let text: string;
    try {
        text = Buffer.from(nativeAead(key, nonce, aadOf(context, sealed.at, sealed.nonce)).decrypt(body)).toString("utf8");
    } catch {
        // a tag that does not verify: another session's, another route's, or changed on the way.
        return { ok: false, why: "sealed" };
    }
    // After the tag, so a forged nonce cannot fill the window.
    const verdict = replay.admit(sealed.nonce, sealed.at, now);
    if (verdict !== "fresh") {
        return { ok: false, why: verdict };
    }
    const ask = S2sCopyAskSchema.safeParse(parseJsonOr(text, undefined));
    return ask.success ? { ok: true, ask: ask.data } : { ok: false, why: "unknown" };
};

/** Ends an answer with why the rest of it does not come. */
export class CopyRefusal extends Error {
    constructor(
        message: string,
        readonly code: S2sCopyError["code"] = "refused",
    ) {
        super(message.slice(0, 500));
        this.name = "CopyRefusal";
    }
}

// How often an answer with nothing to say yet says so: below the hundred seconds the edge holds a silent one for.
const QUIET_MS = 10_000;

const QUIET = Symbol("quiet");

// The next value, or that nothing came for a while. The pending `next` is kept by the caller, so none is lost.
const orQuiet = async <T>(pending: Promise<T>): Promise<T | typeof QUIET> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const quiet = new Promise<typeof QUIET>((resolve) => {
        timer = setTimeout(() => resolve(QUIET), QUIET_MS);
        timer.unref();
    });
    try {
        return await Promise.race([pending, quiet]);
    } finally {
        clearTimeout(timer);
    }
};

/**
 * An answer's lines as its sealed stream. What throws ends it with a line that says why (`CopyRefusal` in its own words,
 * anything else as `words` puts it), so the other side tells an ending from a connection that broke.
 */
export async function* sealedLines(
    lines: AsyncIterable<unknown>,
    session: SessionKey,
    answering: string,
    words: (error: unknown) => S2sCopyError,
): AsyncGenerator<Buffer, void> {
    const salt = streamSalt();
    const sealer = frameSealer(streamKey(session, salt, answering));
    const framed = function* (line: unknown): Generator<Buffer> {
        const bytes = Buffer.from(`${JSON.stringify(line)}\n`);
        for (let at = 0; at < bytes.length; at += BLOCK_BYTES) {
            yield sealer.frame(bytes.subarray(at, at + BLOCK_BYTES));
        }
    };
    yield salt;
    const source = lines[Symbol.asyncIterator]();
    let pending = source.next();
    try {
        for (;;) {
            const step = await orQuiet(pending);
            if (step === QUIET) {
                yield sealer.quiet();
                continue;
            }
            if (step.done === true) {
                break;
            }
            yield* framed(step.value);
            pending = source.next();
        }
    } catch (error) {
        yield* framed({ failed: words(error) });
    } finally {
        // nobody waits on what a source left half way does on its way out.
        void pending.catch(() => undefined);
        void source.return?.(undefined)?.catch(() => undefined);
    }
    yield sealer.last();
}

async function* openedBodies(body: AsyncIterable<Uint8Array>, session: SessionKey, answering: string): AsyncGenerator<Buffer, void> {
    const opener = frameOpener((salt) => streamKey(session, salt, answering));
    for await (const chunk of body) {
        yield* opener.push(chunk);
    }
    opener.end();
}

/** An answer's lines as they arrive, each JSON; the line that says the answer ended early is thrown as `CopyRefusal`. */
export async function* openedLines(body: AsyncIterable<Uint8Array>, session: SessionKey, answering: string): AsyncGenerator<unknown, void> {
    for await (const line of jsonLinesOf(openedBodies(body, session, answering))) {
        const value: unknown = parseJsonOr(line, undefined);
        const failed = S2sCopyErrorSchema.safeParse(value !== null && typeof value === "object" && "failed" in value ? value.failed : undefined);
        if (failed.success) {
            throw new CopyRefusal(failed.data.error, failed.data.code);
        }
        yield value;
    }
}
