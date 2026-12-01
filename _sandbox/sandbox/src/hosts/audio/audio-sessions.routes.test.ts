import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import type { ListeningSession } from "@intentic/sandbox-contract/schemas/audio";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { errorCode } from "../../harness/route-client.testing.js";
import { audioWatchFrames, createAudioRoutes } from "./audio-sessions.routes.js";
import type { ListeningSessions } from "./listening.js";

// `audio.watch` as the editor reads it: everything at once, again after each change, and nothing left subscribed once
// the editor goes.

const SESSION: ListeningSession = {
    id: "listen-a1",
    source: "rog:output",
    label: "Speakers",
    state: "listening",
    startedAt: "2026-12-01T12:00:00.000Z",
    diarize: false,
    transcriptPath: `${WORKSPACE_ROOT}/${STATE_DIR}/records/listening/listen-a1/transcript.jsonl`,
    segments: 0,
    endsAt: "2026-12-01T16:00:00.000Z",
};

test("the watch sends a frame as it starts and one per change, and lets go when the caller does", async () => {
    const listeners = new Set<() => void>();
    let sessions: ListeningSession[] = [];
    const listening = {
        list: async () => sessions,
        live: () => (sessions.length === 0 ? [] : [{ ref: "rog:output", readers: 1 }]),
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
    const caller = new AbortController();
    const frames = audioWatchFrames(listening, caller.signal);
    expect((await frames.next()).value).toEqual({ sessions: [], live: [] });
    const next = frames.next();
    sessions = [SESSION];
    for (const listener of listeners) {
        listener();
    }
    expect((await next).value).toEqual({ sessions: [SESSION], live: [{ ref: "rog:output", readers: 1 }] });
    const last = frames.next();
    caller.abort();
    expect(await last).toEqual({ done: true, value: undefined });
    expect(listeners.size).toBe(0);
});

// `audio.transcript` as the editor reads it: through the sessions' own read, with the query's spelling already parsed,
// and a session nobody started answered as not found.
test("the transcript read answers the session's own read, and a session that does not exist as not found", async () => {
    const asked: { id: string; ask: object }[] = [];
    const segment = { type: "segment", id: 3, final: true, start: SESSION.startedAt, end: SESSION.startedAt, text: "Hello there." } as const;
    const listening = unstubbed<ListeningSessions>("listening", {
        read: async (id, ask) => {
            asked.push({ id, ask });
            return id === SESSION.id ? { session: SESSION, segments: [segment], more: false } : undefined;
        },
    });
    const routes = createAudioRoutes(unstubbed<Parameters<typeof createAudioRoutes>[0]>("services", { auth: undefined, listening }));
    const context: OrpcContext = { headers: new Headers(), method: "GET", url: "/system/audio/sessions/listen-a1/transcript" };
    expect(await call(routes.transcript, { id: SESSION.id, after: "2", partial: "true" }, { context })).toEqual({ session: SESSION, segments: [segment], more: false });
    expect(asked).toEqual([{ id: SESSION.id, ask: { after: 2, partial: true } }]);
    expect(await errorCode(call(routes.transcript, { id: "listen-gone" }, { context }))).toBe("NOT_FOUND");
});
