import type { AudioSources, ListeningSession, ListenStartInput } from "@intentic/sandbox-contract/schemas/audio";
import type { AudioWatchFrame, TranscriptQuery, TranscriptRead } from "@intentic/sandbox-contract/schemas/audio-sessions";
import { type SandboxScope, useSandboxScope } from "../../../client/sandbox/scope/useSandboxScope";

// THE OWNER'S COMPUTERS' SOUND, AS THE EDITOR ASKS FOR IT: the sandbox's `audio` group (contracts/audio.contract.ts,
// schemas/audio.ts), the only file that names it, so a rename there is a change here alone. What may be heard and is
// being heard is anyone's who sees the sandbox, and so is a stop; starting a session and reading its transcript are the
// owner's or a maintainer's, which the daemon holds to whatever this page offers. Every call goes to the sandbox the
// caller stands in (useSandboxScope.ts).

export interface AudioApi {
    readonly sources: () => Promise<AudioSources>;
    readonly start: (input: ListenStartInput) => Promise<ListeningSession>;
    readonly stop: (id: string) => Promise<ListeningSession>;
    // One read of a transcript; with `wait`, held by the daemon until the next words or that many seconds.
    readonly transcript: (input: TranscriptQuery, signal: AbortSignal) => Promise<TranscriptRead>;
    // Every session and every source heard now, first at once and then on each change, until `signal` ends it.
    readonly watch: (signal: AbortSignal) => Promise<AsyncIterable<AudioWatchFrame>>;
}

/** The calls, aimed at sandbox `scope`. */
export const audioApiOf = (scope: SandboxScope): AudioApi => ({
    sources: () => scope.rpc.audio.sources(),
    start: (input) => scope.rpc.audio.start(input),
    stop: (id) => scope.rpc.audio.stop({ id }),
    transcript: (input, signal) => scope.rpc.audio.transcript(input, { signal }),
    watch: (signal) => scope.rpc.audio.watch(undefined, { signal }),
});

/** The calls a component makes, to the sandbox it stands in. */
export const useAudioApi = (): AudioApi => audioApiOf(useSandboxScope());
