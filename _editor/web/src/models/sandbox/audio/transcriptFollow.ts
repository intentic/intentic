import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { ListeningSession, TranscriptSegment } from "@intentic/sandbox-contract/schemas/audio";
import { TRANSCRIPT_QUERY_WAIT_MAX_SECONDS, type TranscriptQuery, type TranscriptRead } from "@intentic/sandbox-contract/schemas/audio-sessions";
import { type MaybeRefOrGetter, onScopeDispose, shallowRef, type ShallowRef, toValue, watch } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { useAudioApi } from "./audioApi";

// A LISTENING SESSION'S TRANSCRIPT AS IT GROWS (2026-12-01): its final segments, read from the start and then from the
// last one in hand, and the running guess at speech still going on, which the next final of the same id replaces. While
// the session runs each read is held by the daemon until the next words come (or a short wait runs out), so the page
// follows speech as it is heard without asking on a clock; once it has stopped and nothing more is left, reading ends.

export interface TranscriptView {
    readonly session: ListeningSession | undefined;
    readonly segments: readonly TranscriptSegment[];
    readonly partial: TranscriptSegment | undefined;
    // The last read failed, in the daemon's words; reading carries on after a pause.
    readonly error: string | undefined;
    // No session has this id (removed by retention, or never there): nothing will be read.
    readonly missing: boolean;
}

export interface TranscriptSeams {
    readonly read: (input: TranscriptQuery, signal: AbortSignal) => Promise<TranscriptRead>;
    readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;
}

// How long one read may be held for the next words: the daemon's own ceiling for the editor's reads.
const HOLD_SECONDS = TRANSCRIPT_QUERY_WAIT_MAX_SECONDS;
// The pause before reading again after a read failed.
const RETRY_MS = 3_000;

const EMPTY: TranscriptView = { session: undefined, segments: [], partial: undefined, error: undefined, missing: false };

// One read's question: everything after the last final in hand, with the running guess, held when there is nothing new.
const queryOf = (id: string, after: number | undefined, hold: boolean): TranscriptQuery => {
    const query: TranscriptQuery = { id, partial: `true` };
    if (after !== undefined) {
        query.after = after;
    }
    if (hold) {
        query.wait = HOLD_SECONDS;
    }
    return query;
};

// What a read that answered makes of the view: its finals added on, its guess in place of the last one.
const answered = (view: TranscriptView, answer: TranscriptRead): TranscriptView => ({
    session: answer.session,
    segments: view.segments.concat(answer.segments),
    partial: answer.session.state === `stopped` ? undefined : answer.partial,
    error: undefined,
    missing: false,
});

// The view as it stood, saying why the last read failed.
const failed = (view: TranscriptView, error: string): TranscriptView => ({ ...view, error });

type ReadOutcome = { readonly kind: `answer`; readonly answer: TranscriptRead } | { readonly kind: `missing` } | { readonly kind: `failed`; readonly error: string };

const readOnce = async (seams: TranscriptSeams, query: TranscriptQuery, signal: AbortSignal): Promise<ReadOutcome> => {
    try {
        return { kind: `answer`, answer: await seams.read(query, signal) };
    } catch (error) {
        return error instanceof SandboxHttpError && error.status === 404 ? { kind: `missing` } : { kind: `failed`, error: errorMessage(error) };
    }
};

/** The transcript of session `id` as each read leaves it, until the session has stopped and been read to its end. */
export async function* transcriptViews(seams: TranscriptSeams, id: string, signal: AbortSignal): AsyncGenerator<TranscriptView> {
    let view = EMPTY;
    let after: number | undefined;
    // The first read answers at once; later ones hold while there is nothing new to answer.
    let hold = false;
    // allow(product-polling): each read is a long poll the daemon holds until a new segment lands, so a live session is
    // followed as it speaks; the only timed wait is the retry after a failed read.
    while (!signal.aborted) {
        const outcome = await readOnce(seams, queryOf(id, after, hold), signal);
        if (signal.aborted) {
            return;
        }
        if (outcome.kind === `missing`) {
            yield { ...view, error: undefined, missing: true };
            return;
        }
        if (outcome.kind === `failed`) {
            view = failed(view, outcome.error);
            yield view;
            await seams.wait(RETRY_MS, signal);
            continue;
        }
        const { answer } = outcome;
        view = answered(view, answer);
        after = answer.segments.at(-1)?.id ?? after;
        yield view;
        const live = answer.session.state !== `stopped`;
        if (!live && !answer.more) {
            return;
        }
        hold = live && !answer.more;
    }
}

/** Session `id`'s transcript, read while the calling component lives and started afresh when `id` changes. */
export const useTranscript = (id: MaybeRefOrGetter<string | undefined>): ShallowRef<TranscriptView> => {
    const api = useAudioApi();
    const seams: TranscriptSeams = { read: (input, signal) => api.transcript(input, signal), wait: (ms, signal) => sleep(ms, { signal }) };
    const view = shallowRef<TranscriptView>(EMPTY);
    let run: AbortController | undefined;
    const stop = (): void => {
        run?.abort();
        run = undefined;
    };
    watch(
        () => toValue(id),
        (session) => {
            stop();
            view.value = EMPTY;
            if (session === undefined) {
                return;
            }
            const mine = new AbortController();
            run = mine;
            void (async () => {
                for await (const next of transcriptViews(seams, session, mine.signal)) {
                    if (mine.signal.aborted) {
                        return;
                    }
                    view.value = next;
                }
            })();
        },
        { immediate: true },
    );
    onScopeDispose(stop);
    return view;
};
