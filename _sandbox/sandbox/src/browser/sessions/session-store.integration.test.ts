import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { lstat, mkdir, readlink, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import {
    acquireProfileLock,
    clearMarker,
    clearSession,
    endAgentBrowsers,
    hasSession,
    holdProfile,
    isProfileOpen,
    launchSessionDir,
    markConnected,
    moveSession,
    passkeyPath,
    profileHolder,
    profileOwner,
    releaseProfileLock,
    sessionDir,
    singletonHost,
} from "./session-store.js";

const tempRoot = (): string => mkdtempSync(join(tmpdir(), "browser-sess-"));

test("sessionDir is the account's profile under .intentic/local/browser", () => {
    const root = WORKSPACE_ROOT;
    expect(sessionDir(root, "reddit")).toBe(join(root, ".intentic", "local", "browser", "reddit"));
});

test("hasSession flips on the connected marker; clearSession resets it", async () => {
    const root = tempRoot();
    expect(hasSession(root, "reddit")).toBe(false);
    await markConnected(root, "reddit");
    expect(hasSession(root, "reddit")).toBe(true);
    // Per-account: connecting reddit doesn't connect x.
    expect(hasSession(root, "x")).toBe(false);
    await clearSession(root, "reddit");
    expect(hasSession(root, "reddit")).toBe(false);
});

test("accounts of the same site connect, and disconnect, independently", async () => {
    const root = tempRoot();
    expect(sessionDir(root, "reddit-work")).not.toBe(sessionDir(root, "reddit-personal"));

    await markConnected(root, "reddit-work");
    // Not born connected off the first account's login.
    expect(hasSession(root, "reddit-personal")).toBe(false);

    await markConnected(root, "reddit-personal");
    await writeFile(passkeyPath(root, "reddit-work"), JSON.stringify({ credentials: [] }));
    await writeFile(passkeyPath(root, "reddit-personal"), JSON.stringify({ credentials: [] }));

    // Disconnecting one leaves the other signed in, passkey included.
    await clearSession(root, "reddit-work");
    expect(hasSession(root, "reddit-work")).toBe(false);
    expect(existsSync(passkeyPath(root, "reddit-work"))).toBe(false);
    expect(hasSession(root, "reddit-personal")).toBe(true);
    expect(existsSync(passkeyPath(root, "reddit-personal"))).toBe(true);
});

test("the passkey store sits beside the profile and is cleared with the session", async () => {
    const root = tempRoot();
    expect(passkeyPath(root, "npmjs")).toBe(join(root, ".intentic", "local", "browser", "npmjs.passkeys.json"));
    await markConnected(root, "npmjs");
    await writeFile(passkeyPath(root, "npmjs"), JSON.stringify({ credentials: [] }));
    expect(existsSync(passkeyPath(root, "npmjs"))).toBe(true);
    await clearSession(root, "npmjs");
    expect(existsSync(passkeyPath(root, "npmjs"))).toBe(false);
});

test("every set-aside copy of the passkey store goes where the store goes", async () => {
    const root = tempRoot();
    await markConnected(root, "npmjs");
    await writeFile(passkeyPath(root, "npmjs"), JSON.stringify({ credentials: [] }));
    await writeFile(`${passkeyPath(root, "npmjs")}.corrupt`, `{"first"`);
    await writeFile(`${passkeyPath(root, "npmjs")}.corrupt.1790000000000`, `{"second"`);

    await moveSession(root, "npmjs", "npm-work");
    expect(
        [".corrupt", ".corrupt.1790000000000"].map((suffix) => [existsSync(`${passkeyPath(root, "npmjs")}${suffix}`), existsSync(`${passkeyPath(root, "npm-work")}${suffix}`)]),
    ).toEqual([
        [false, true],
        [false, true],
    ]);

    await clearSession(root, "npm-work");
    expect([".corrupt", ".corrupt.1790000000000"].map((suffix) => existsSync(`${passkeyPath(root, "npm-work")}${suffix}`))).toEqual([false, false]);
});

test("the login lock is exclusive per account", () => {
    expect(isProfileOpen("youtube")).toBe(false);
    expect(acquireProfileLock("youtube")).toBe(true);
    expect(isProfileOpen("youtube")).toBe(true);
    // One guided login at a time per account: a second acquire while held fails.
    expect(acquireProfileLock("youtube")).toBe(false);
    // Different accounts, even of the same site, lock independently.
    expect(acquireProfileLock("reddit-work")).toBe(true);
    expect(acquireProfileLock("reddit-personal")).toBe(true);
    releaseProfileLock("youtube");
    releaseProfileLock("reddit-work");
    releaseProfileLock("reddit-personal");
    expect(isProfileOpen("youtube")).toBe(false);
});

test("taking a profile ends the agents' browsers on it alone, and one that comes up meanwhile", async () => {
    const ended: string[] = [];
    const browser = (name: string) => async (): Promise<void> => {
        ended.push(name);
    };
    const releases = [holdProfile("youtube", browser("first")), holdProfile("youtube", browser("second")), holdProfile("reddit-work", browser("other"))];
    const gone = holdProfile("youtube", browser("gone"));
    gone();

    expect(acquireProfileLock("youtube")).toBe(true);
    await endAgentBrowsers("youtube");
    expect(ended).toEqual(["first", "second"]);
    // Prepared before the lock was taken, spawned after: it must not sit on the owner's profile.
    releases.push(holdProfile("youtube", browser("late")));
    expect(ended).toEqual(["first", "second", "late"]);

    releaseProfileLock("youtube");
    releases.forEach((release) => release());
    await endAgentBrowsers("youtube");
    expect(ended).toHaveLength(3);
});

test("a profile's holder is the browser its lock names, and never a process that only took over the number", async () => {
    const dir = tempRoot();
    expect(await profileHolder(dir)).toBeUndefined();
    // This test's own process: alive, and no browser on that directory.
    symlinkSync(`${hostname()}-${String(process.pid)}`, join(dir, "SingletonLock"));
    expect(await profileHolder(dir)).toBeUndefined();
    rmSync(join(dir, "SingletonLock"));

    const browser = spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)", `--user-data-dir=${dir}`], { stdio: "ignore" });
    try {
        await once(browser, "spawn");
        symlinkSync(`${hostname()}-${String(browser.pid)}`, join(dir, "SingletonLock"));
        expect(await profileHolder(dir)).toBe(browser.pid);
    } finally {
        browser.kill("SIGKILL");
    }
});

// Identity as profile owner.

test("profileOwner: identity-born accounts share the identity's browser; everything else owns its own", () => {
    const identity: Capability = { id: "main", kind: "identity", config: { email: "me@gmail.com", openAccounts: "off" } };
    const born: Capability = { id: "reddit-main", kind: "browser", config: { platform: "reddit", identity: "main" } };
    const standalone: Capability = { id: "reddit-personal", kind: "browser", config: { platform: "reddit" } };
    expect(profileOwner(identity)).toBe("main");
    expect(profileOwner(born)).toBe("main");
    expect(profileOwner(standalone)).toBe("reddit-personal");
    // Same paths: the born account and its identity share a profile dir and passkey store.
    const root = tempRoot();
    expect(sessionDir(root, profileOwner(born))).toBe(sessionDir(root, profileOwner(identity)));
    expect(passkeyPath(root, profileOwner(born))).toBe(passkeyPath(root, profileOwner(identity)));
});

// clearMarker removes only the entry's marker; profile and passkeys belong to the identity and stay.
// clearSession is the full teardown, for the owner itself.
test("clearMarker disconnects one entry without touching the shared profile", async () => {
    const root = tempRoot();
    await markConnected(root, "main");
    await markConnected(root, "reddit-main");
    await markConnected(root, "x-main");
    await writeFile(passkeyPath(root, "main"), JSON.stringify({ credentials: [] }));

    await clearMarker(root, "reddit-main");
    expect(hasSession(root, "reddit-main")).toBe(false);
    expect(hasSession(root, "main")).toBe(true);
    expect(hasSession(root, "x-main")).toBe(true);
    expect(existsSync(passkeyPath(root, "main"))).toBe(true);
});

// Chromium's own three links, as a browser holding the profile leaves them.
const lockProfile = async (dir: string, holder: string): Promise<void> => {
    await mkdir(dir, { recursive: true });
    await symlink(holder, join(dir, "SingletonLock"));
    await symlink("/tmp/org.chromium.Chromium.p2KMp2/SingletonSocket", join(dir, "SingletonSocket"));
    await symlink("11991777197380076790", join(dir, "SingletonCookie"));
};

const present = async (path: string): Promise<boolean> => (await lstat(path).catch(() => undefined)) !== undefined;

test("singletonHost reads the hostname off a lock target, dashes in it included", () => {
    expect(singletonHost("32d3b615cb2a-218466")).toBe("32d3b615cb2a");
    expect(singletonHost("my-laptop-local-42")).toBe("my-laptop-local");
    expect(singletonHost("no-pid-here")).toBeUndefined();
    expect(singletonHost("-42")).toBeUndefined();
});

test("launchSessionDir clears a lock a previous container left, so Chromium doesn't refuse the profile", async () => {
    const root = tempRoot();
    const dir = sessionDir(root, "identity");
    await lockProfile(dir, "32d3b615cb2a-218466");
    await writeFile(join(dir, "Local State"), "{}");

    expect(await launchSessionDir(root, "identity")).toBe(dir);
    expect(await present(join(dir, "SingletonLock"))).toBe(false);
    expect(await present(join(dir, "SingletonSocket"))).toBe(false);
    expect(await present(join(dir, "SingletonCookie"))).toBe(false);
    // Only the lock goes; the profile it guarded stays.
    expect(existsSync(join(dir, "Local State"))).toBe(true);
});

test("launchSessionDir leaves a lock naming this host to Chromium, which can tell a live holder", async () => {
    const root = tempRoot();
    const dir = sessionDir(root, "identity");
    await lockProfile(dir, `${hostname()}-${process.pid}`);

    await launchSessionDir(root, "identity");
    expect(await readlink(join(dir, "SingletonLock"))).toBe(`${hostname()}-${process.pid}`);
    expect(await present(join(dir, "SingletonSocket"))).toBe(true);
});

test("launchSessionDir is a no-op on a profile never opened or not yet made", async () => {
    const root = tempRoot();
    expect(await launchSessionDir(root, "fresh")).toBe(sessionDir(root, "fresh"));
    await mkdir(sessionDir(root, "unlocked"), { recursive: true });
    expect(await launchSessionDir(root, "unlocked")).toBe(sessionDir(root, "unlocked"));
});
