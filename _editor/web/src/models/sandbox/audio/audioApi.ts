import type { AudioSources, ListeningSession, ListenStartInput } from "@intentic/sandbox-contract/schemas/audio";
import type { AudioWatchFrame, TranscriptQuery, TranscriptRead } from "@intentic/sandbox-contract/schemas/audio-sessions";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";

// THE OWNER'S COMPUTERS' SOUND, AS THE EDITOR ASKS FOR IT: the sandbox's `audio` group (contracts/audio.contract.ts,
// schemas/audio.ts), the only file that names it, so a rename there is a change here alone. What may be heard and is
// being heard is anyone's who sees the sandbox, and so is a stop; starting a session and reading its transcript are the
// owner's or a maintainer's, which the daemon holds to whatever this page offers. Every call goes to the sandbox on screen.

export interface AudioApi {
    readonly sources: () => Promise<AudioSources>;
    readonly start: (input: ListenStartInput) => Promise<ListeningSession>;
    readonly stop: (id: string) => Promise<ListeningSession>;
    // One read of a transcript; with `wait`, held by the daemon until the next words or that many seconds.
    readonly transcript: (input: TranscriptQuery, signal: AbortSignal) => Promise<TranscriptRead>;
    // Every session and every source heard now, first at once and then on each change, until `signal` ends it.
    readonly watch: (signal: AbortSignal) => Promise<AsyncIterable<AudioWatchFrame>>;
}

export const audioApi: AudioApi = {
    sources: () => sandboxRpc.audio.sources(),
    start: (input) => sandboxRpc.audio.start(input),
    stop: (id) => sandboxRpc.audio.stop({ id }),
    transcript: (input, signal) => sandboxRpc.audio.transcript(input, { signal }),
    watch: (signal) => sandboxRpc.audio.watch(undefined, { signal }),
};
