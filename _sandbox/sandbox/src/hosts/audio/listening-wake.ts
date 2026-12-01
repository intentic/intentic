import { wrapOutsideContent } from "@intentic/base/outside-text";
import type { TranscriptSegment } from "@intentic/sandbox-contract/schemas/audio";
import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { TurnStarter } from "../../seams/turn-starter.js";
import { deliverWake } from "../../seams/wake-delivery.js";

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

export interface WakeAsk {
    readonly conversationId: string;
    readonly prompt: string;
    // The outside-content source the prompt carries (`audio:<ref>`).
    readonly outside: string;
    // One per heard segment, so a delivery made twice is met with the first one's receipt.
    readonly messageId: string;
}

export interface WakeServices {
    // The turn the conversation's own routing would take (conversations' `conversationProfile`); undefined for one gone.
    readonly profileOf: (conversationId: string) => TurnProfile | undefined;
    readonly turns: Pick<TurnStarter, "say">;
}

/**
 * Continues the conversation through the one door for the sandbox's own words (seams/wake-delivery.ts): into its live
 * turn, a turn of its own, or queued; never into an archived one, which only a person's words reopen. Answers what
 * became of it, for the transcript's note.
 */
export const wakeConversation = async (services: WakeServices, ask: WakeAsk): Promise<string> => {
    const profile = services.profileOf(ask.conversationId);
    if (profile === undefined) {
        return `the conversation ${ask.conversationId} that started this session no longer exists, so nobody was woken.`;
    }
    const receipt = await deliverWake(
        { turns: services.turns },
        { conversationId: ask.conversationId, prompt: ask.prompt, voice: "sandbox", source: "listening", outside: ask.outside, messageId: ask.messageId, profile },
    );
    if ("invalid" in receipt) {
        return `the wake could not be delivered: ${receipt.invalid}`;
    }
    if ("why" in receipt) {
        return `the conversation ${ask.conversationId} took nothing: ${receipt.why}`;
    }
    return `continued the conversation ${ask.conversationId} (${receipt.delivered}).`;
};
