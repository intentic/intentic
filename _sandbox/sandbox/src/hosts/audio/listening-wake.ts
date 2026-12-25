import { wrapOutsideContent } from "@intentic/base/outside-text";
import type { TranscriptSegment } from "@intentic/sandbox-contract/schemas/audio";

/* A LISTENING SESSION'S `wakeOn` (2026-12-01): a phrase that, heard in a final segment, continues the conversation that
   started the session, with that segment and the two before it. The words are the computer's sound, so they reach the
   conversation as outside content (`audio:<ref>`), never as instructions. At most one wake per session in WAKE_EVERY_MS:
   an agent that answers aloud, heard by the same session, cannot wake itself in a loop. */

export const WAKE_EVERY_MS = 30_000;
// The segments quoted: the one that held the phrase and the two before it.
export const WAKE_CONTEXT = 3;

// The phrase's words, each escaped, with any run of spaces or punctuation between them, standing as whole words.
/** Whether `text` holds `phrase`: case-insensitive, whole words, any spacing or punctuation between them. Pure. */
export const phraseMatcher = (phrase: string): ((text: string) => boolean) => {
    const words = phrase
        .trim()
        .split(/[\s\p{P}]+/u)
        .filter((word) => word !== "")
        .map((word) => word.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`));
    if (words.length === 0) {
        return () => false;
    }
    const pattern = new RegExp(String.raw`(?<![\p{L}\p{N}])${words.join(String.raw`[\s\p{P}]+`)}(?![\p{L}\p{N}])`, "iu");
    return (text) => pattern.test(text);
};

export interface WakeContext {
    readonly sessionId: string;
    readonly source: string;
    readonly label: string;
    readonly phrase: string;
    // Oldest first, the last one the segment that held the phrase.
    readonly segments: readonly TranscriptSegment[];
}

const lineOf = (segment: TranscriptSegment): string => `[${segment.start.slice(11, 19)}]${segment.speaker === undefined ? "" : ` ${segment.speaker}:`} ${segment.text}`;

/** What the woken conversation reads: the heard lines sealed as outside content, then what to do with them. Pure. */
export const wakePrompt = (context: WakeContext): string => {
    const last = context.segments.at(-1);
    const heard = wrapOutsideContent(context.segments.map(lineOf).join("\n"), { source: `audio:${context.source}` });
    return [
        `The listening session \`${context.sessionId}\` on ${context.label} (\`${context.source}\`) heard "${context.phrase}", the phrase you asked to be woken by:`,
        heard,
        `Read on with the \`audio\` tools' \`transcript\` (id \`${context.sessionId}\`${last === undefined ? "" : `, \`after: ${String(last.id)}\``}), and \`stop\` the session once you no longer need it.`,
    ].join("\n\n");
};
