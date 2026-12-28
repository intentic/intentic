import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import type { ListeningSession } from "@intentic/sandbox-contract/schemas/audio";
import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { errorCode } from "../../harness/route-client.testing.js";
import { createAudioRoutes } from "./audio-sessions.routes.js";
import type { ListeningSessions } from "./listening.js";
import { toolActor } from "../../auth/actor.js";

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
    const context: OrpcContext = { headers: new Headers(), method: "GET", url: "/system/audio/sessions/listen-a1/transcript", actor: toolActor("loopback") };
    expect(await call(routes.transcript, { id: SESSION.id, after: "2", partial: "true" }, { context })).toEqual({ session: SESSION, segments: [segment], more: false });
    expect(asked).toEqual([{ id: SESSION.id, ask: { after: 2, partial: true } }]);
    expect(await errorCode(call(routes.transcript, { id: "listen-gone" }, { context }))).toBe("NOT_FOUND");
});
