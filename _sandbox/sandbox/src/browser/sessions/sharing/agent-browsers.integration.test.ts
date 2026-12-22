import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { within } from "@intentic/base/async";
import { claimProfile, type ClaimTiming, endAgentBrowsers, holdProfile } from "./agent-browsers.js";
import type { AgentBrowser } from "./running-browsers.js";
import { clearBrowserHelp, closeBrowserSession, openBrowserSession, raiseBrowserHelp } from "../browser-sessions.js";
import { acquireProfileLock, releaseProfileLock } from "../session-store.js";

// Who gets an account's profile when more than one wants it, with stand-ins for the agents' browsers: profile-takeover's
// own suite does it with real ones.

// Spare after a minute unused, and a wait short enough to run out inside a test.
const TIMING: ClaimTiming = { spareAfterMs: 60_000, waitMs: 150 };

let dir: string;
const cleanups: (() => unknown)[] = [];

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "agent-browsers-"));
    // A Chromium on the profile, as its lock names one.
    const chromium = spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)", `--user-data-dir=${dir}`], { stdio: "ignore" });
    cleanups.push(() => chromium.kill("SIGKILL"));
    await once(chromium, "spawn");
    symlinkSync(`${hostname()}-${String(chromium.pid)}`, join(dir, "SingletonLock"));
});

afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
        await cleanup();
    }
    rmSync(dir, { recursive: true, force: true });
});

// An agent's browser on a profile, letting go of it when ended as its process exiting does; `ended` is what it was told.
const agentOn = (profile: string, conversationId: string, idleMs: () => number | undefined): { readonly ended: string[]; readonly leave: () => void; readonly answer: () => void } => {
    const ended: string[] = [];
    const listeners = new Set<() => void>();
    let release = (): void => undefined;
    const browser: AgentBrowser = {
        conversationId,
        idleMs,
        onAnswered: (answered) => {
            listeners.add(answered);
            return () => listeners.delete(answered);
        },
        end: async (reason) => {
            ended.push(reason);
            release();
        },
    };
    release = holdProfile(profile, browser);
    cleanups.push(() => release());
    return { ended, leave: () => release(), answer: () => listeners.forEach((answered) => answered()) };
};

test("an account nobody has open is given at once", async () => {
    expect(await claimProfile("free", dir, "asks", TIMING)).toBeUndefined();
});

test("a browser its agent has stopped using is ended for the next one, and its agent told who for", async () => {
    const parent = agentOn("mixamo", "parent", () => 60_000);
    const elsewhere = agentOn("reddit", "parent", () => 60_000);
    expect(await claimProfile("mixamo", dir, "child", TIMING)).toBeUndefined();
    expect(parent.ended).toEqual([expect.stringContaining('conversation "child" needed the account')]);
    expect(elsewhere.ended).toEqual([]);
});

test("a browser in use is left alone, and the one asking is told whose it is and how to ask", async () => {
    const busy = agentOn("mixamo", "parent", () => 5_000);
    const refusal = await claimProfile("mixamo", dir, "child", TIMING);
    expect(refusal).toContain('conversation "parent" has this account\'s browser open');
    expect(refusal).toContain("last used 5s ago");
    expect(refusal).toContain("agents message parent");
    expect(refusal).toContain("Leave its processes alone");
    expect(busy.ended).toEqual([]);
});

test("a browser waiting on a person's help is in use, however long since its agent last called it", async () => {
    const asking = agentOn("mixamo", "parent", () => 60 * 60_000);
    const session = openBrowserSession({ sessionId: "7a4e0e61-0000-4000-8000-000000000001", server: "mixamo", port: 1, owner: "parent" }) ?? "";
    cleanups.push(() => closeBrowserSession(session));
    raiseBrowserHelp("mixamo", { requestId: "help-1", message: "sign in", requestedAt: 0 }, () => undefined);
    expect(await claimProfile("mixamo", dir, "child", TIMING)).toContain("in use right now");
    expect(asking.ended).toEqual([]);

    clearBrowserHelp("help-1");
    expect(await claimProfile("mixamo", dir, "child", TIMING)).toBeUndefined();
    expect(asking.ended).toHaveLength(1);
});

// A wait far longer than the test may take: only what happens in it can end it.
const PATIENT: ClaimTiming = { spareAfterMs: 60 * 60_000, waitMs: 60 * 60_000 };

test("a wait ends as the other agent's turn does, or as it closes the browser itself", async () => {
    const leaving = agentOn("mixamo", "parent", () => 1_000);
    const first = claimProfile("mixamo", dir, "child", PATIENT);
    leaving.leave();
    expect(await first).toBeUndefined();
    expect(leaving.ended).toEqual([]);

    // The browser goes while the call that closes it is still out, so its answer is what says the account is free.
    const used: { idleMs?: number } = {};
    const closing = agentOn("mixamo", "parent", () => used.idleMs);
    const second = claimProfile("mixamo", dir, "child", PATIENT);
    rmSync(join(dir, "SingletonLock"));
    expect(await within(second, 100, "still waiting")).toBe("still waiting");
    used.idleMs = 0;
    closing.answer();
    expect(await second).toBeUndefined();
    expect(closing.ended).toHaveLength(1);
});

test("a browser that has not answered a call yet is starting, not closed", async () => {
    rmSync(join(dir, "SingletonLock"));
    const starting = agentOn("mixamo", "parent", () => undefined);
    expect(await claimProfile("mixamo", dir, "child", TIMING)).toContain("in use right now");
    expect(starting.ended).toEqual([]);
});

test("of two agents' browsers that come up together, the later is ended and told whose the account is", () => {
    const sooner = agentOn("mixamo", "one", () => undefined);
    const later = agentOn("mixamo", "two", () => undefined);
    expect(sooner.ended).toEqual([]);
    expect(later.ended).toEqual([expect.stringContaining('conversation "one" opened the account')]);
});

test("its owner takes a profile from the agent on it alone, and from one that comes up meanwhile", async () => {
    const using = agentOn("youtube", "one", () => undefined);
    const other = agentOn("reddit", "one", () => undefined);
    expect(acquireProfileLock("youtube")).toBe(true);
    cleanups.push(() => releaseProfileLock("youtube"));
    await endAgentBrowsers("youtube");
    expect(using.ended).toEqual([expect.stringContaining("its owner")]);
    // Prepared before the lock was taken, spawned after: it must not sit on the owner's profile.
    expect(agentOn("youtube", "two", () => undefined).ended).toEqual([expect.stringContaining("its owner")]);
    expect(other.ended).toEqual([]);
});
