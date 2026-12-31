import { tmpSweepAgeOf } from "./reaping/scratch-sweep.js";
import { type AgentSessionState, parseSessionOwner, reapableAgentSessionNames, reapableTaggedSessionNames, sessionKind, sessionsOf, type TerminalPolicy } from "./reaping/session-policy.js";

/* The terminal half of the reaper's policy: which agent sessions go, decided purely from what tmux lists and the owner stop clock. */

const NOW = 1_780_000_000_000;
const MINUTE = 60_000;
const GRACE = 10 * MINUTE;
const IDLE = 60 * MINUTE;

const session = (overrides: Partial<AgentSessionState> & { name: string }): AgentSessionState => ({
    owner: "conv-1",
    attached: false,
    // Just used, so the idle ceiling never decides a test that is not about it.
    activityAt: NOW - MINUTE,
    ...overrides,
});

const policy = (overrides: Partial<TerminalPolicy> = {}): TerminalPolicy => ({
    // Every owner stopped an hour ago unless a test says otherwise.
    ownerStoppedSince: () => NOW - 60 * MINUTE,
    liveNames: new Set<string>(),
    graceMs: GRACE,
    idleMs: IDLE,
    ...overrides,
});

test("a stopped conversation's session goes once the grace has passed: live panes are not a defence", () => {
    expect(reapableAgentSessionNames([session({ name: "agent-a" })], NOW, policy())).toEqual(["agent-a"]);
});

test("a session in use goes neither while its owner runs nor before the grace is up", () => {
    expect(reapableAgentSessionNames([session({ name: "agent-a" })], NOW, policy({ ownerStoppedSince: () => undefined }))).toEqual([]);
    expect(reapableAgentSessionNames([session({ name: "agent-a" })], NOW, policy({ ownerStoppedSince: () => NOW - GRACE + MINUTE }))).toEqual([]);
});

// The case the stop clock structurally cannot reach: a conversation that goes on working never stops, so every
// session it has replaced is held, and so is whatever is stuck inside one.
test("a working owner's stale session still goes, on the session's own clock", () => {
    const stale = session({ name: "agent-stale", activityAt: NOW - IDLE });
    const recent = session({ name: "agent-recent", activityAt: NOW - IDLE + MINUTE });
    const live = policy({ ownerStoppedSince: () => undefined });
    expect(reapableAgentSessionNames([stale, recent], NOW, live)).toEqual(["agent-stale"]);
});

test("the idle ceiling yields to the two absolutes: attached, and a turn in flight", () => {
    const stale = { name: "agent-stale", owner: "conv-1", attached: false, activityAt: NOW - 10 * IDLE };
    const live = policy({ ownerStoppedSince: () => undefined });
    expect(reapableAgentSessionNames([{ ...stale, attached: true }], NOW, live)).toEqual([]);
    expect(reapableAgentSessionNames([stale], NOW, policy({ ownerStoppedSince: () => undefined, liveNames: new Set(["agent-stale"]) }))).toEqual([]);
});

test("an unowned session is judged by its own idle clock against the same grace", () => {
    const idle = session({ name: "agent-idle", owner: undefined, activityAt: NOW - GRACE });
    const busy = session({ name: "agent-busy", owner: undefined, activityAt: NOW - MINUTE });
    expect(reapableAgentSessionNames([idle, busy], NOW, policy())).toEqual(["agent-idle"]);
});

test("the /tmp sweep keeps its own ages, and touches no name it does not know", () => {
    expect(tmpSweepAgeOf("intentic-run-x")).toBe(24 * 60 * MINUTE);
    expect(tmpSweepAgeOf("intentic-land-x")).toBe(6 * 60 * MINUTE);
    expect(tmpSweepAgeOf("tsx-0")).toBeUndefined();
    expect(tmpSweepAgeOf("my-offload-x")).toBeUndefined();
});

// 2026-10-05: a session an agent made by hand (`tmux new-session` from its shell) carries its conversation, and goes once
// that conversation is gone for good; one nobody can name is left alone.
test("a pane listing is read a session at a time, each the sandbox's own, an agent's, or nobody's", () => {
    const pane = (name: string, owner: string | undefined, activity = "1779996400") =>
        ({ session: name, on: "owner" as const, sessionKey: `$${name}`, attached: false, activity, owner, pid: 1, dead: false });
    const sessions = sessionsOf([pane("agent-a", "conv-1", ""), pane("dev", "conv-2"), pane("dev", "conv-2", "1"), pane("work", ""), pane("intentic-server-pin", undefined)], NOW);
    expect(sessions.map((entry) => [entry.name, sessionKind(entry), entry.activityAt])).toEqual([
        // An unreadable stamp is "just now": it gates a kill.
        ["agent-a", "own", NOW],
        ["dev", "tagged", 1_779_996_400_000],
        ["work", "untagged", 1_779_996_400_000],
        ["intentic-server-pin", "own", 1_779_996_400_000],
    ]);
});

test("an agent's hand-made session goes once its conversation is gone past the grace, and never on doubt", () => {
    const dev = session({ name: "dev", owner: "conv-gone" });
    const gone = (owner: string): number | undefined => (owner === "conv-gone" ? NOW - GRACE : undefined);
    expect(reapableTaggedSessionNames([dev], NOW, { goneSince: gone, graceMs: GRACE })).toEqual(["dev"]);
    expect(reapableTaggedSessionNames([dev], NOW, { goneSince: () => NOW - GRACE + MINUTE, graceMs: GRACE })).toEqual([]);
    // Standing, or the registry cannot say.
    expect(reapableTaggedSessionNames([dev], NOW, { goneSince: () => undefined, graceMs: GRACE })).toEqual([]);
    // Attached is absolute here too, and neither the sandbox's own sessions nor nobody's are this sweep's.
    expect(reapableTaggedSessionNames([{ ...dev, attached: true }], NOW, { goneSince: gone, graceMs: GRACE })).toEqual([]);
    expect(reapableTaggedSessionNames([session({ name: "agent-x", owner: "conv-gone" })], NOW, { goneSince: gone, graceMs: GRACE })).toEqual([]);
    expect(reapableTaggedSessionNames([session({ name: "work", owner: undefined })], NOW, { goneSince: gone, graceMs: GRACE })).toEqual([]);
});

test("the owner a hand-made session's shell carried in is read from tmux's environment listing", () => {
    expect(parseSessionOwner("INTENTIC_TURN_OWNER=conv-7\n")).toBe("conv-7");
    // tmux marks a variable the attaching client lacked as removed, and says nothing for one never set.
    expect(parseSessionOwner("-INTENTIC_TURN_OWNER\n")).toBeUndefined();
    expect(parseSessionOwner("")).toBeUndefined();
});
