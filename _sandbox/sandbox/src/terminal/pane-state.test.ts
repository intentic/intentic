import { foreground, paneStates } from "./pane-state.js";

// One PANE_FORMAT line per pane, so a multi-window session reports many; session_activity repeats per line,
// pane_dead_status is empty while alive.
const ACTIVITY = 1_780_000_000;
type Pane = [dead: 0 | 1, status: string, command: string];
const stateOf = (...panes: Pane[]) => paneStates(panes.map(([dead, status, command]) => `s\t${dead}\t${status}\t${ACTIVITY}\t${command}\t`).join("\n")).get("s");

// The busy dot reads liveCommand, so a live pane behind finished ones still counts; the exit status is the last window's.
test.each<[string, Pane[], object]>([
    ["mid-turn, the last window running", [[1, "0", ""], [0, "", "pnpm"]], { live: true, command: "pnpm", liveCommand: "pnpm", exitCode: undefined }],
    ["a live window behind a finished one", [[0, "", "pnpm"], [1, "0", ""]], { live: true, command: "", liveCommand: "pnpm" }],
    ["every window finished", [[1, "0", "vitest"], [1, "1", "vitest"]], { live: false, liveCommand: undefined, exitCode: 1 }],
    ["a command running after a failed one", [[1, "1", ""], [0, "", "intentic"]], { live: true, exitCode: undefined }],
    ["an idle shell", [[0, "", "zsh"]], { live: true, liveCommand: "zsh", activityAt: ACTIVITY * 1000, closeAt: undefined }],
])("%s", (_name, panes, state) => {
    expect(stateOf(...panes)).toMatchObject(state);
});

test("a session is busy with whatever is in front of its shell, and with nothing at an idle prompt", () => {
    expect([foreground("pnpm"), foreground("zsh"), foreground(undefined)]).toEqual(["pnpm", undefined, undefined]);
});

test("a field tmux left blank reads the safe way: alive, since the flag gates a destructive sweep, and of unknown age", () => {
    expect(paneStates("s\t\t\t\tzsh\n\n").get("s")).toMatchObject({ live: true, activityAt: 0 });
    expect(paneStates("\n")).toEqual(new Map());
});

test("a session's close deadline comes back in epoch ms, and anything but a positive integer is none", () => {
    const closeAt = (close: string) => paneStates(`s\t0\t\t${ACTIVITY}\tzsh\t${close}`).get("s")?.closeAt;
    expect(["1780000010000", "", "soon", "0"].map(closeAt)).toEqual([1_780_000_010_000, undefined, undefined, undefined]);
});
