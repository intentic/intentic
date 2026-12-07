// What the daemon reads off tmux's panes, shared by the terminals list (system.routes.ts) and the runtime sampler
// (runtime-watch.ts), so the two can never disagree about a session's state. Sharing the format string and the fold
// rules out that class of drift.

// The tmux session option a closed terminal carries until it is ended (ending/terminal-close.ts): when, in epoch ms. On
// the session rather than in the daemon, so a restart finds what it had promised to end, and every listing hides it.
export const CLOSE_AT_OPTION = "@intentic_close_at";

// The one list-panes -F line both readers parse; one line per pane, so a multi-window session reports many. The close
// deadline is last: a session option, the same on every pane's line, empty on a session nobody closed.
export const PANE_FORMAT = `#{session_name}\t#{pane_dead}\t#{pane_dead_status}\t#{session_activity}\t#{pane_current_command}\t#{${CLOSE_AT_OPTION}}`;

// The image's default shell; pane_current_command reads this at idle, which `foreground` reads as not busy.
export const SHELL = "zsh";

// One row per session: live if any pane is; command/exitCode come from the last pane (a corpse once it finishes);
// liveCommand skips finished panes, since the last pane is normally dead while a live one runs beside it.
export interface PaneState {
    readonly command: string;
    readonly live: boolean;
    readonly exitCode: number | undefined;
    readonly activityAt: number;
    // Foreground command of the last still-alive pane, undefined when every pane is dead; see `foreground` below.
    readonly liveCommand: string | undefined;
    // When a closed session is ended (CLOSE_AT_OPTION), undefined for one nobody closed: hidden until then.
    readonly closeAt: number | undefined;
}

// One PANE_FORMAT line as tmux wrote it, or undefined when the line isn't one (blank tail, a session that ended
// mid-read).
export interface Pane {
    readonly name: string;
    readonly command: string;
    readonly alive: boolean;
    readonly exitCode: number | undefined;
    readonly activityAt: number;
    readonly closeAt: number | undefined;
}

const parsePane = (line: string): Pane | undefined => {
    const [name, dead, status, activity, command, close] = line.split("\t");
    if (name === undefined || name === "" || command === undefined) {
        return undefined;
    }
    const exitCode = Number.parseInt(status ?? "", 10);
    const activitySeconds = Number(activity);
    const closeAt = Number(close === undefined || close === "" ? Number.NaN : close);
    return {
        name,
        command,
        // Unparseable `pane_dead` reads as alive, the same safe direction the sweep takes.
        alive: dead !== "1",
        exitCode: Number.isFinite(exitCode) ? exitCode : undefined,
        activityAt: Number.isFinite(activitySeconds) && activitySeconds > 0 ? activitySeconds * 1000 : 0,
        // Anything but a positive integer is no deadline: the session stays listed, the side a person can still see.
        closeAt: Number.isSafeInteger(closeAt) && closeAt > 0 ? closeAt : undefined,
    };
};

/** Each pane a PANE_FORMAT listing names, in tmux's order: the session and its foreground command among them. */
export const paneLines = (stdout: string): Pane[] => stdout.split("\n").flatMap((line) => parsePane(line) ?? []);

export const paneStates = (stdout: string): Map<string, PaneState> => {
    const states = new Map<string, PaneState>();
    for (const line of stdout.split("\n")) {
        const pane = parsePane(line);
        if (pane === undefined) {
            continue;
        }
        const prior = states.get(pane.name);
        states.set(pane.name, {
            command: pane.command,
            live: pane.alive || prior?.live === true,
            exitCode: pane.exitCode,
            activityAt: pane.activityAt,
            liveCommand: pane.alive ? pane.command : prior?.liveCommand,
            closeAt: pane.closeAt ?? prior?.closeAt,
        });
    }
    return states;
};

// What is running in a session, in one word, or undefined at an idle prompt; not a boolean, since "pnpm build" is
// answerable and a flag isn't. Read off pane_current_command, the field the tab's busy dot and the sampler both watch.
export const foreground = (liveCommand: string | undefined): string | undefined =>
    liveCommand === undefined || liveCommand === SHELL ? undefined : liveCommand;
