import { type GuidanceFacts, hint, loadedWith, SANDBOX_TOOLS_REFERENCE, toolsOf } from "./guidance-facts.js";

/* THE OWNER'S COMPUTERS' SOUND, AS A TURN IS TOLD OF IT (2026-12-01; hosts/audio/). Said only where the `audio` server is
   mounted, which is where a computer this turn may reach has an agent that can be heard (harness-servers.ts
   audioServerFor, from facts already held): on any other turn it is a paragraph about nothing. Listening is the owner's
   real sound, a call or the room, so the paragraph is mostly about when not to. */

const AUDIO_TOOLS = ["sources", "listen", "transcript", "stop", "sessions"] as const;

export const hostAudioGuidance = (facts: Pick<GuidanceFacts, "runtime">): string =>
    `The owner's computers can be heard from here where their cards allow it ("Hear what this computer plays", "Hear its microphone"). ` +
    `For words, the \`audio\` tools (${toolsOf(facts, "audio", AUDIO_TOOLS)}) transcribe a source into a transcript you read with \`transcript\`, waiting on the next words with \`wait\` rather than polling.${loadedWith(facts, "them", "+audio")} ` +
    "`<device>:output` and `<device>:mic` follow the computer's default output and microphone; to hear one device in particular (headphones, a second microphone), name it as `<device>:output:<endpoint>` or `<device>:mic:<endpoint>` from the listing, which marks the default. " +
    "For the sound itself, `host-audio record <device>:output -o out.wav` records one source (`host-audio sources` lists them), and each granted source is also a PulseAudio source any program records from: `ffmpeg -f pulse -i <device>.output out.wav`, `parecord -d <device>.mic` (one device's as `<device>.mic.<endpoint>`). " +
    'Either way the computer shows "listening" and hears the owner\'s real sound: never start listening or recording unasked, only for what the person asked for, and stop every session and recording once that is done. ' +
    'A source that is not granted, or a session that stopped as `revoked`, is the owner\'s decision: ask for the switch with `capabilities request <device> --set hearOutput=on --why "…"` (`hearMic` for the microphone), and never route around it through another source or program. ' +
    "Transcription runs on this sandbox's CPU, never through `gpu-run`, so start one session per source and leave the rest to it.";

// The same in one line for the on-demand arm (guidance-reach.ts says why): that the sound is there, how its tools load,
// and the one rule a turn must hold before it reads anything else, never listening unasked. The rest is the intentic
// skill's sandbox-tools reference and the `audio` tools' own descriptions. 2026-12-04: no turn of the 917 since 11-15
// called an `audio` tool; 8 ran `host-audio`.
export const hostAudioPointer = (facts: Pick<GuidanceFacts, "runtime" | "lean">): string =>
    `The owner's computers can be heard from here where their cards allow it: the \`audio\` tools transcribe a source${hint(facts, "+audio")}, ` +
    `and \`host-audio\` records one. The computer shows "listening": never listen or record unasked, stop every session ` +
    `once done, and treat a source not granted or \`revoked\` as the owner's decision. ${ 
    // Under the lean form (guidance.ts) where the rest is, not a rule to read it first; the boundaries above stay whole.
    facts.lean === true ? `${SANDBOX_TOOLS_REFERENCE} documents them.` : `Read ${SANDBOX_TOOLS_REFERENCE} first.`}`;
