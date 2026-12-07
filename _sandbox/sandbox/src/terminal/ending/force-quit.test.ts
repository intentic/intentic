import { frontCommand, frontProcesses, type ProcRow } from "./force-quit.js";

// One terminal's processes as /proc reads them. The pane's shell is 100 and leads session 100.
const SHELL = 100;
const row = (pid: number, ppid: number, pgrp: number, comm: string, session = SHELL): ProcRow => ({ pid, ppid, pgrp, session, tpgid: 0, comm });
const pids = (rows: readonly ProcRow[]): number[] => rows.map((taken) => taken.pid).toSorted((a, b) => a - b);

// `cargo test` in front (group 200), one of its workers in a group of its own, and a job the person left in the
// background before it (group 400).
const busy = [
    row(SHELL, 1, SHELL, "zsh"),
    row(200, SHELL, 200, "cargo"),
    row(201, 200, 200, "rustc"),
    row(300, 201, 300, "test-worker"),
    row(301, 300, 300, "test-worker"),
    row(400, SHELL, 400, "tail"),
];

test("takes the foreground group and what descends from it, sparing the shell and its background job", () => {
    expect(pids(frontProcesses(busy, SHELL, 200))).toEqual([200, 201, 300, 301]);
    expect(frontCommand(frontProcesses(busy, SHELL, 200), SHELL, 200)).toBe("cargo");
});

test("finds a descendant however the rows are ordered", () => {
    expect(pids(frontProcesses(busy.toReversed(), SHELL, 200))).toEqual([200, 201, 300, 301]);
});

test("leaves alone a process outside the pane's session, whatever it descends from", () => {
    // A daemon that called setsid is in a session of its own: not this terminal's any more.
    const escaped = [...busy, row(500, 201, 500, "daemonized", 500)];
    expect(pids(frontProcesses(escaped, SHELL, 200))).toEqual([200, 201, 300, 301]);
});

test("takes nothing at a shell's prompt, where the foreground group is the shell's own", () => {
    const idle = [row(SHELL, 1, SHELL, "zsh"), row(400, SHELL, 400, "tail")];
    expect(frontProcesses(idle, SHELL, SHELL)).toEqual([]);
});

test("takes nothing on a terminal without a foreground group", () => {
    expect(frontProcesses(busy, SHELL, -1)).toEqual([]);
    expect(frontProcesses(busy, SHELL, 0)).toEqual([]);
});

// An agent's pane runs its command under `bash <runner>`, which keeps every child in its own group: the group is the
// pane's, so the runner stays (it writes the command's status) and what it runs goes.
test("in a pane run without job control, takes the pane's group but never the pane's own process", () => {
    const runner = [row(SHELL, 1, SHELL, "bash"), row(210, SHELL, SHELL, "bash"), row(211, 210, SHELL, "pnpm"), row(212, 211, 212, "node")];
    expect(pids(frontProcesses(runner, SHELL, SHELL))).toEqual([210, 211, 212]);
    expect(frontCommand(frontProcesses(runner, SHELL, SHELL), SHELL, SHELL)).toBe("bash");
});
