import type { SandboxSummary } from "@intentic/api-contract";
import { answerOf } from "./sandboxAnswer";

/* WHETHER A SANDBOX IS AWAKE, AS ITS LOGO WEARS IT, for every strip of sandbox logos: Intentic OS's bar (shell/os/OsBar.vue),
 * the app's unrolled rail and Home's list on a phone (features/home/HomeSandboxes.vue), the phone's sandbox bar. One model
 * and one dot (components/rail/SandboxPresenceDot.vue) so the same sandbox reads the same wherever it is listed.
 *
 * It is a dot in the tile's lower right corner, where Slack and Discord put a person's presence, and NOT the logo's
 * strength (2026-12-07). On the OS bar the strength already says where the screen is, so it had nothing left to say
 * about sleep; on the rail a dimmed tile meant "its last read failed", so a sandbox asleep, which opens at a press, wore
 * the same faded look as one that is broken, and both looked disabled. Asleep is the ordinary state of a quiet sandbox,
 * so it wears nothing: what is marked is the exception, a sandbox awake, and more strongly one whose agents work.
 * Fading is kept for what cannot be reached now (a fault, or asleep on a computer that is off). Pure, so the table is
 * pinned by a test. */

// - working: answering, with an agent at work there
// - awake: answering, nothing at work
// - starting: a hosted machine on its way up
// - asleep: stopped for being quiet; opening it starts it
// - away: asleep on a computer that is off or offline, so nothing can start it now
// - fault: should be up and does not answer
// - unknown: nothing read yet and nothing said about it
export type SandboxPresence = `working` | `awake` | `starting` | `asleep` | `away` | `fault` | `unknown`;

// What a poll of the sandbox's attention last found (models/home/homeFacts.ts `AttentionReading` fits it).
export interface PresenceReading {
    // Its last read went unanswered.
    readonly unreachable: boolean;
    // How many of its agents work, when its last read answered.
    readonly working?: number | undefined;
}

export const presenceOf = (sandbox: SandboxSummary, reading: PresenceReading | undefined): SandboxPresence => {
    switch (answerOf(sandbox, reading === undefined ? undefined : !reading.unreachable)) {
        case `answering`:
            return (reading?.working ?? 0) > 0 ? `working` : `awake`;
        case `asleep`:
            return `asleep`;
        case `unwakeable`:
            return `away`;
        case `starting`:
            return `starting`;
        case `not-answering`:
            return `fault`;
        case `unknown`:
            return `unknown`;
    }
};

// Drawn faded and grey: it cannot be reached now, which is the one thing a logo's strength still says about a sandbox.
export const fadedPresence = (presence: SandboxPresence | undefined): boolean => presence === `fault` || presence === `away`;
