// What the listening indicator lists out of a watch frame: each running session by name, a source read raw beside them,
// a stopped session not at all, and several collapsed to a count.
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import type { ListeningSession } from "@intentic/sandbox-contract/schemas/audio";
import { hearingName, hearingsOf, hearingSummary, sessionFacts, sessionsByRef, sourceWords } from "./hearing";

const session = (id: string, source: string, label: string, extra: Partial<ListeningSession> = {}): ListeningSession => ({
    id,
    source,
    label,
    state: `listening`,
    startedAt: `2026-12-01T12:00:00.000Z`,
    diarize: false,
    transcriptPath: `${WORKSPACE_ROOT}/${STATE_DIR}/records/listening/${id}/transcript.jsonl`,
    segments: 0,
    endsAt: `2026-12-01T16:00:00.000Z`,
    ...extra,
});

it("lists running sessions by computer and source, and says one by name", () => {
    const frame = { sessions: [session(`a`, `rog:output`, `Speakers`), session(`b`, `rog:mic`, `Mic`, { state: `stopped` })], live: [{ ref: `rog:output`, readers: 1 }] };
    const hearings = hearingsOf(frame);
    expect(hearings.map((hearing) => [hearing.kind, hearing.ref])).toEqual([[`session`, `rog:output`]]);
    expect(hearingSummary(hearings)).toBe(`rog — Speakers`);
    expect([...sessionsByRef(frame).keys()]).toEqual([`rog:output`]);
});

it("lists a source read raw beside a session on it, and collapses several to a count", () => {
    const frame = {
        sessions: [session(`a`, `rog:output`, `Speakers`)],
        live: [
            { ref: `rog:output`, readers: 2 },
            { ref: `omen:mic`, readers: 1, since: `2026-12-01T12:30:00.000Z` },
        ],
    };
    const hearings = hearingsOf(frame);
    expect(hearings.map((hearing) => [hearing.kind, hearingName(hearing)])).toEqual([
        [`session`, `rog — Speakers`],
        [`stream`, `rog — Sound it plays`],
        [`stream`, `omen — Microphone`],
    ]);
    expect(hearingSummary(hearings)).toBe(`3 sources`);
    expect(hearingsOf(undefined)).toEqual([]);
    expect(sourceWords(`rog:app:4120`)).toBe(`Program 4120`);
});

it("says how long a session has run, when it stops by itself, and that its sound is kept", () => {
    const now = Date.parse(`2026-12-01T12:12:00.000Z`);
    const facts = sessionFacts(session(`a`, `rog:output`, `Speakers`, { recordingPath: `/x.ogg`, state: `reconnecting` }), now);
    expect(facts[0]).toBe(`Reconnecting…`);
    expect(facts[1]).toBe(`12m`);
    expect(facts[2]).toMatch(/^stops at /u);
    expect(facts[3]).toBe(`recording sound`);
    expect(sessionFacts(session(`b`, `rog:mic`, `Mic`), now)).toHaveLength(2);
});
