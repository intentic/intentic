import { procedure } from "../protocol/route-meta.js";
import { streamOf } from "../protocol/routes.js";
import { AudioSourcesSchema, ListeningSessionSchema, ListenStartInputSchema } from "../schemas/audio.js";
import { AudioWatchFrameSchema, ListeningIdInputSchema, ListeningSessionsSchema, TranscriptQuerySchema, TranscriptReadSchema } from "../schemas/audio-sessions.js";

/* THE OWNER'S COMPUTERS' SOUND, FOR THE EDITOR (2026-12-01; schemas/audio.ts). What the sandbox may hear and is hearing,
   the listening sessions that transcribe it, what each one heard, and the stop that ends one. Raw sound is not here: it is `host-audio` and
   the PulseAudio sources, for programs in the sandbox (hosts/audio/audio.routes.ts). An agent starts and reads sessions
   through its `audio` tools, which hold to the same rules. */

// Seeing what is heard is anyone's who sees the sandbox: a computer showing "listening" should never be a secret.
const seeRoute = procedure.meta({ floor: "viewer" });

// Starting one captures the owner's real sound: the owner or a maintainer, in person, never a program's credential.
const startRoute = procedure.meta({ panel: false, control: "never" });

// Reading one is what was said in the owner's room or on their call: the owner or a maintainer, as starting one is. A
// viewer may see that a session runs and stop it, never read what it heard.
const readRoute = procedure.meta({ floor: "maintainer", panel: false, control: "never" });

// Ending one is always safe, so anyone who sees the sandbox may.
const stopRoute = procedure.meta({ floor: "viewer" });

export const audioContract = {
    sources: seeRoute
        .route({
            method: "GET",
            path: "/system/audio/sources",
            summary: "What this sandbox may hear on the owner's computers",
            description:
                "Every connected computer's sources: what it plays, its microphone, and each program playing sound where its agent lists them. A source that cannot be heard says why in `reason`, naming the card switch to turn on by its label, or the computer offline or its agent too old. Asks each computer whose connection is up for its listing; one that is not is listed from its card.",
        })
        .output(AudioSourcesSchema),
    sessions: seeRoute
        .route({
            method: "GET",
            path: "/system/audio/sessions",
            summary: "Listening sessions, running and kept",
            description:
                "Every listening session, newest first: the ones transcribing now and the ones kept on record until the retention settings remove them, each with its source, who started it, its state, why it stopped, and where its transcript is.",
        })
        .output(ListeningSessionsSchema),
    start: startRoute
        .route({
            method: "POST",
            path: "/system/audio/sessions",
            summary: "Start transcribing a computer's sound",
            description:
                "Opens the source on its computer, which shows that it is listening for as long as the session runs, and transcribes it into the session's transcript. Refused when the source's card switch is off, the computer is offline or its agent too old. Stops by itself after `maxMinutes` (else the `audio.maxListenMinutes` setting), when the switch goes off, or when the stream cannot be had back. The owner or a maintainer only. Recorded in the audit log.",
        })
        .input(ListenStartInputSchema)
        .output(ListeningSessionSchema),
    transcript: readRoute
        .route({
            method: "GET",
            path: "/system/audio/sessions/{id}/transcript",
            summary: "Read a listening session's transcript",
            description:
                "The session's final segments after `after`, oldest first, and with `partial` the running guess at speech still going on. With nothing new yet and `wait` set, holds for the next words that long. `more` says further final segments follow: read again from the last one's id. The owner or a maintainer only.",
        })
        .input(TranscriptQuerySchema)
        .output(TranscriptReadSchema),
    stop: stopRoute
        .route({
            method: "POST",
            path: "/system/audio/sessions/{id}/stop",
            summary: "Stop a listening session",
            description:
                "Ends the session: speech still being heard is finished into the transcript, and the computer stops listening once nothing else here reads that source. Stopping one that already stopped answers it as it is. Recorded in the audit log.",
        })
        .input(ListeningIdInputSchema)
        .output(ListeningSessionSchema),
    watch: procedure
        .meta({ floor: "viewer", stream: true })
        .route({
            method: "GET",
            path: "/system/audio/watch",
            summary: "Follow listening sessions and what is being heard",
            description:
                "Every session and every source a computer is being heard on now (by a session, `host-audio record` or a PulseAudio recorder), first as you subscribe and again whenever one starts, changes state or stops.",
        })
        .output(streamOf(AudioWatchFrameSchema)),
};
