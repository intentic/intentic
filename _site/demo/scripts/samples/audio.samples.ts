import type { GroupSamples } from "./context.ts";

// The fixture's paired computer's sound (src/daemon/audio/audio.handler.ts). A session is started on what it plays, the
// one source its card lets the sandbox hear that nothing transcribes yet; the transcript read and the stop are the call
// in Zoom the demo opens on already transcribing, so stopping it is the run's last change and nothing it started is left
// but the fresh session.
export const audioSamples: GroupSamples<`audio`> = ({ host }) => ({
    sources: undefined,
    sessions: undefined,
    start: { source: `${host}:output`, language: `en` },
    transcript: { id: `listen-zoom-call`, partial: `true` },
    stop: { id: `listen-zoom-call` },
    watch: undefined,
});
