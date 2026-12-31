import { jobSessionLabel, PUSH_SESSION, type ReapPolicy, reapableSessions } from "./terminal-session.js";
import type { TmuxPane } from "./tmux-watch.js";

/* The retention sweep's policy. */

const NOW = 1_780_000_000_000;
const HOUR = 3_600_000;

const pane = (session: string, idleMs: number, over: Partial<TmuxPane> = {}): TmuxPane => ({
    session,
    on: "owner",
    sessionKey: session,
    attached: false,
    activity: String(Math.round((NOW - idleMs) / 1000)),
    owner: undefined,
    pid: 1,
    dead: true,
    ...over,
});
const reap = (panes: TmuxPane[], policy: Partial<ReapPolicy> = {}): string[] =>
    reapableSessions(panes, NOW, { keep: () => false, finishedRunAt: () => undefined, ...policy });

test("finished jobs and abandoned shells age out, each on its own clock", () => {
    expect(reap([pane("job-old", 5 * HOUR), pane("job-recent", HOUR / 6), pane("web-yesterday", 20 * HOUR), pane("web-abandoned", 60 * HOUR)])).toEqual(["job-old", "web-abandoned"]);
});

test.each<[string, TmuxPane[]]>([
    ["an agent's session, which its conversation retires", [pane("agent-old", 300 * HOUR)]],
    ["a dev server, which is stopped explicitly", [pane("panel-app", 200 * HOUR)]],
    ["a job with any live pane", [pane("job-busy", 9 * HOUR, { dead: false }), pane("job-busy", 9 * HOUR)]],
    ["a session a browser is looking at", [pane("job-watched", 9 * HOUR, { attached: true })]],
    ["one whose activity stamp is unreadable", [pane("job-nostamp", 0, { activity: "" })]],
])("spares %s", (_name, panes) => {
    expect(reap(panes)).toEqual([]);
});

test("`keep` spares work the panes can't see: a job whose runner has more queued", () => {
    expect(reap([pane("job-slow", 3 * HOUR), pane("job-build", 3 * HOUR)], { keep: (session) => session === "job-slow" })).toEqual(["job-build"]);
});

/* A one-shot run (an install, a project's checks) leaves its shell sitting at a prompt, so its pane is alive and
 * its session looks exactly like a dev server nobody has typed in. Only the process manager knows it ended, which
 * is why the sweep asks rather than reads it off tmux. */
test("a finished one-shot run ages out on the manager's stamp, though its shell is alive at a prompt", () => {
    const finishedRunAt = (session: string): number => (session === "panel-root--verify" ? NOW - 5 * HOUR : NOW - HOUR / 6);
    expect(reap([pane("panel-root--verify", 0, { dead: false }), pane("panel-web--install", 0, { dead: false })], { finishedRunAt })).toEqual(["panel-root--verify"]);
});

test("a job session reads as a name rather than as its id", () => {
    expect(jobSessionLabel(PUSH_SESSION)).toBe("Push");
    expect(jobSessionLabel("job-capability-demo")).toBe("Capability demo");
});
