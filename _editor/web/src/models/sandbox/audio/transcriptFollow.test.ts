// A transcript read as it grows: from the start, then after the last final in hand and held while nothing is new, the
// guess replaced by its final, reading ending once a stopped session is read to its end, a failed read tried again, and
// a session that is not there said once.
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import type { ListeningSession, TranscriptSegment } from "@intentic/sandbox-contract/schemas/audio";
import type { TranscriptQuery, TranscriptRead } from "@intentic/sandbox-contract/schemas/audio-sessions";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import { type TranscriptSeams, type TranscriptView, transcriptViews } from "./transcriptFollow";

const SESSION: ListeningSession = {
    id: `listen-a1`,
    source: `rog:output`,
    label: `Speakers`,
    state: `listening`,
    startedAt: `2026-12-01T12:00:00.000Z`,
    diarize: false,
    transcriptPath: `${WORKSPACE_ROOT}/${STATE_DIR}/records/listening/listen-a1/transcript.jsonl`,
    segments: 0,
    endsAt: `2026-12-01T16:00:00.000Z`,
};

const segment = (id: number, text: string, final = true): TranscriptSegment => ({
    type: `segment`,
    id,
    final,
    start: `2026-12-01T12:00:0${String(id)}.000Z`,
    end: `2026-12-01T12:00:0${String(id)}.500Z`,
    text,
});

// Reads answered in turn from `answers`; each question is kept for the assertions.
const scripted = (answers: readonly (TranscriptRead | Error)[]) => {
    const asked: TranscriptQuery[] = [];
    const waits: number[] = [];
    let next = 0;
    const seams: TranscriptSeams = {
        read: async (input) => {
            asked.push(input);
            const answer = answers[next];
            next += 1;
            if (answer === undefined) {
                throw new Error(`read past the script`);
            }
            if (answer instanceof Error) {
                throw answer;
            }
            return answer;
        },
        wait: async (ms) => {
            waits.push(ms);
        },
    };
    return { seams, asked, waits };
};

const collect = async (seams: TranscriptSeams): Promise<TranscriptView[]> => {
    const views: TranscriptView[] = [];
    for await (const view of transcriptViews(seams, SESSION.id, new AbortController().signal)) {
        views.push(view);
    }
    return views;
};

it("reads from the start, then after the last final held for the next words, until the stopped session is read out", async () => {
    const stopped: ListeningSession = { ...SESSION, state: `stopped`, stopReason: `asked`, stoppedAt: `2026-12-01T12:05:00.000Z` };
    const read = scripted([
        { session: SESSION, segments: [segment(0, `Hello.`)], partial: segment(1, `Every`, false), more: false },
        { session: SESSION, segments: [segment(1, `Everyone here?`)], more: false },
        { session: stopped, segments: [], partial: segment(2, `Bye`, false), more: false },
    ]);
    const views = await collect(read.seams);
    expect(read.asked).toEqual([
        { id: SESSION.id, partial: `true` },
        { id: SESSION.id, partial: `true`, after: 0, wait: 20 },
        { id: SESSION.id, partial: `true`, after: 1, wait: 20 },
    ]);
    expect(views.map((view) => [view.segments.map((one) => one.text), view.partial?.text])).toEqual([
        [[`Hello.`], `Every`],
        [[`Hello.`, `Everyone here?`], undefined],
        [[`Hello.`, `Everyone here?`], undefined],
    ]);
    expect(views.at(-1)?.session?.state).toBe(`stopped`);
});

it("reads on at once while more finals wait, says a failed read and tries again, and says a missing session once", async () => {
    const read = scripted([
        { session: SESSION, segments: [segment(0, `One.`)], more: true },
        new Error(`The sandbox is restarting.`),
        { session: SESSION, segments: [segment(1, `Two.`)], more: false },
        new SandboxHttpError(404, `No listening session is called "listen-a1".`),
    ]);
    const views = await collect(read.seams);
    expect(read.asked.map((query) => [query.after, query.wait])).toEqual([
        [undefined, undefined],
        [0, undefined],
        [0, undefined],
        [1, 20],
    ]);
    expect(read.waits).toEqual([3_000]);
    expect(views.map((view) => [view.segments.length, view.error, view.missing])).toEqual([
        [1, undefined, false],
        [1, `The sandbox is restarting.`, false],
        [2, undefined, false],
        [2, undefined, true],
    ]);
});
