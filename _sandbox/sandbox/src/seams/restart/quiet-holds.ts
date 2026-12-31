import { type Periodic, startPeriodic } from "@intentic/base/async";
import type { AutoUpdateHold } from "@intentic/sandbox-contract/schemas/updates";

// WHAT A RESTART AT A MOMENT NOBODY CHOSE WAITS FOR, ONE ANSWER (2026-12-23), read off the daemon by
// bootstrap/restart/quiet-now.ts. The automatic update waited for agents, people, terminals and what is scheduled shortly; a
// rebuild asked to wait and a checkout rebuild's restart (hosts/idle) asked only whether an agent was mid-turn, so either
// could restart the sandbox under somebody typing, or a minute before an automation was due.

// A terminal that printed within this window is somebody's work still going (a build, a test run, a person typing).
export const TERMINAL_QUIET_MS = 10 * 60_000;
// ...until the restart has waited this long: a dev server that logs every few minutes must not hold a release forever.
// Agents and people never stop holding it, since cutting either is exactly what this exists not to do.
export const TERMINAL_PATIENCE_MS = 24 * 60 * 60_000;
// An app on the owner's screen gets as long (2026-12-28): a browser or a chat app left open for weeks must not hold a
// release forever, but a restart closes it under whoever is using it. An app with more to lose says so itself
// (`api.work.hold`), as a running game does.
export const SCREEN_APP_PATIENCE_MS = TERMINAL_PATIENCE_MS;
// A background command an agent left running and waits on gets as long too (2026-12-29): a build that prints nothing for ten
// minutes was cut by an update the terminal's own quiet let through, and one that never ends must not hold a release.
export const JOB_PATIENCE_MS = TERMINAL_PATIENCE_MS;
// An automation or a scheduled message due this soon would land in the restart; it goes first.
export const SCHEDULE_LEAD_MS = 10 * 60_000;

// What is going on in this sandbox right now, as the moment is judged.
export interface QuietActivity {
    // Agents mid-turn or landing, subagents and workflows running, by name.
    readonly working: readonly string[];
    // Agents whose turn is over but whose background command still runs, waited on for its end, by name.
    readonly jobs: readonly string[];
    // People with the editor on screen and in use, by name.
    readonly people: readonly string[];
    // Whether an app of this sandbox is open on the owner's screen (desktop/on-screen-apps.ts). Its window is no editor
    // tab, so somebody using it is not among the people.
    readonly screenApp: boolean;
    // The latest terminal output, in ms; 0 for none.
    readonly terminalAt: number;
    // The soonest scheduled moment (an automation's run, a scheduled message), in ms; 0 for none.
    readonly dueAt: number;
}

// Before a switch of the daemon's program alone, which is over in seconds: what is due sooner goes first.
const SWITCH_LEAD_MS = 60_000;

/**
 * What a switch of the program waits for (switch-in-place.ts): what ending the daemon would cut, and no more. Terminals, dev
 * servers, background commands and people at the editor go on through it.
 */
export const switchHolds = (cut: readonly string[], dueAt: number, now: number): AutoUpdateHold[] => [
    ...(cut.length > 0 ? [{ kind: "agents", names: [...cut] }] : []),
    ...(dueAt > 0 && dueAt - now <= SWITCH_LEAD_MS ? [{ kind: "schedule", until: dueAt }] : []),
];

/** What a restart wanted since `waitingSince` waits for, the one most likely to last first; empty means now is the moment. */
export const quietHolds = ({ working, jobs, people, screenApp, terminalAt, dueAt }: QuietActivity, waitingSince: number, now: number): AutoUpdateHold[] => {
    const holds: AutoUpdateHold[] = [];
    const agents = [...working, ...(now - waitingSince < JOB_PATIENCE_MS ? jobs : [])];
    if (agents.length > 0) {
        holds.push({ kind: "agents", names: agents });
    }
    if (people.length > 0) {
        holds.push({ kind: "people", names: [...people] });
    }
    if (screenApp && now - waitingSince < SCREEN_APP_PATIENCE_MS) {
        holds.push({ kind: "screen-app" });
    }
    if (dueAt > 0 && dueAt - now <= SCHEDULE_LEAD_MS) {
        holds.push({ kind: "schedule", until: dueAt });
    }
    const terminalBusy = terminalAt > 0 && now - terminalAt < TERMINAL_QUIET_MS;
    if (terminalBusy && now - waitingSince < TERMINAL_PATIENCE_MS) {
        holds.push({ kind: "terminal", until: terminalAt + TERMINAL_QUIET_MS });
    }
    return holds;
};

// A poll that runs only while the last look wanted it: what is waited for (a terminal going quiet, a schedule's lead
// running out, a machine connecting) lapses unannounced, and a download's marker can stop beating with no change.
export const pacedPoll = (look: () => void, everyMs: number) => {
    let loop: Periodic | undefined;
    return {
        pace: (wanted: boolean): void => {
            if (wanted) {
                // allow(product-polling): what a restart waits for lapses with no event (see above).
                loop ??= startPeriodic({ everyMs, run: look });
            } else {
                loop?.dispose();
                loop = undefined;
            }
        },
    };
};
