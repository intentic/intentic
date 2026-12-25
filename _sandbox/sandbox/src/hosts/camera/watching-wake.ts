import { wrapOutsideContent } from "@intentic/base/outside-text";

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
