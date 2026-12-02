import { wrapOutsideContent } from "@intentic/base/outside-text";
import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import type { TurnStarter } from "../../seams/turn-starter.js";
import { deliverWake } from "../../seams/wake-delivery.js";

/* A WATCHING SESSION'S `wakeOnChange` (2026-12-02): a change past the session's `onChange` continues the conversation
   that started it, naming the frame that showed it. What the camera saw is the owner's room, so the frame's description
   reaches the conversation as outside content (`camera:<ref>`), never as instructions. At most one wake per session in
   WAKE_EVERY_MS: a scene that keeps moving (a person pacing, a screen in view) wakes the conversation once a minute,
   not on every frame. */

export const WAKE_EVERY_MS = 60_000;

export interface WakeContext {
    readonly sessionId: string;
    readonly camera: string;
    readonly label: string;
    // The kept frame that showed the change, its time at the computer and its share of the picture.
    readonly framePath: string;
    readonly at: string;
    readonly change: number;
}

/** What the woken conversation reads: what was seen, sealed as outside content, then what to do about it. Pure. */
export const wakePrompt = (context: WakeContext): string => {
    const seen = wrapOutsideContent(`At ${context.at.slice(11, 19)} ${String(Math.round(context.change * 100))}% of the picture changed. The frame: ${context.framePath}`, {
        source: `camera:${context.camera}`,
    });
    return [
        `The watching session \`${context.sessionId}\` on ${context.label} (\`${context.camera}\`) saw the scene change, as you asked to be woken for:`,
        seen,
        `Look at the frame (read the file, or take a fresh \`snapshot\` with the \`camera\` tools), read what else it kept with \`events\` (id \`${context.sessionId}\`, \`since: ${context.at}\`), and \`stop\` the session once you no longer need it.`,
    ].join("\n\n");
};

export interface WakeAsk {
    readonly conversationId: string;
    readonly prompt: string;
    // The outside-content source the prompt carries (`camera:<ref>`).
    readonly outside: string;
    // One per kept frame, so a delivery made twice is met with the first one's receipt.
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
 * became of it, for the session's events.
 */
export const wakeConversation = async (services: WakeServices, ask: WakeAsk): Promise<string> => {
    const profile = services.profileOf(ask.conversationId);
    if (profile === undefined) {
        return `the conversation ${ask.conversationId} that started this session no longer exists, so nobody was woken.`;
    }
    const receipt = await deliverWake(
        { turns: services.turns },
        { conversationId: ask.conversationId, prompt: ask.prompt, voice: "sandbox", source: "watching", outside: ask.outside, messageId: ask.messageId, profile },
    );
    if ("invalid" in receipt) {
        return `the wake could not be delivered: ${receipt.invalid}`;
    }
    if ("why" in receipt) {
        return `the conversation ${ask.conversationId} took nothing: ${receipt.why}`;
    }
    return `continued the conversation ${ask.conversationId} (${receipt.delivered}).`;
};
