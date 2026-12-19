import { type GuidanceFacts, hint, loadedWith, SANDBOX_TOOLS_REFERENCE, toolsOf } from "./guidance-facts.js";
const AUDIO_TOOLS = ["sources", "listen", "transcript", "stop", "sessions"] as const;
export const hostAudioGuidance = (facts: Pick<GuidanceFacts, "runtime" | "reachLoaders">): string =>
    `The owner's computers can be heard from here where their cards allow it ("Hear what this computer plays", "Hear its microphone"). ` +
    `For words, the \`audio\` tools (${toolsOf(facts, "audio", AUDIO_TOOLS)}) transcribe a source into a transcript you read with \`transcript\`, with \`wait\` returning the next words.${loadedWith(facts, "them", "+audio", "audio")} ` +
    "`<device>:output` and `<device>:mic` follow the computer's default output and microphone; to hear one device in particular (headphones, a second microphone), name it as `<device>:output:<endpoint>` or `<device>:mic:<endpoint>` from the listing, which marks the default. " +
    "For the sound itself, `host-audio record <device>:output -o out.wav` records one source (`host-audio sources` lists them), and each granted source is also a PulseAudio source any program records from: `ffmpeg -f pulse -i <device>.output out.wav`, `parecord -d <device>.mic` (one device's as `<device>.mic.<endpoint>`). " +
    "Either way the computer shows \"listening\" and hears the owner's real sound: listening and recording require the owner's request and are authorized only for its duration. " +
    'A source that is not granted, or a session that stopped as `revoked`, is the owner\'s decision: the switch is requested through `capabilities request <device> --set hearOutput=on --why "…"` (`hearMic` for the microphone). Other sources or programs do not extend that grant. ' +
    "Transcription runs on this sandbox's CPU, never through `gpu-run`, and each session transcribes one source.";
export const hostAudioPointer = (facts: Pick<GuidanceFacts, "runtime" | "reachLoaders">): string =>
    `The owner's computers can be heard from here where their cards allow it: the \`audio\` tools transcribe a source${hint(facts, "+audio", "audio")}, ` +
    `and \`host-audio\` records one. The computer shows "listening": listening and recording require the owner's request for their duration. A source not granted or \`revoked\` is unavailable. ${`${SANDBOX_TOOLS_REFERENCE} documents them.`}`;
