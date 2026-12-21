import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, readlink, rename, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, dirname, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { BrowserConfig, Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { statePath } from "../../state-paths.js";

// A logged-in session for one profile owner is a persistent Chromium profile at sessionDir, written by
// browser-profile.routes.ts and read by @playwright/mcp via --user-data-dir; lives under .intentic on /work, gitignored,
// surviving a rebuild.
// profileOwner is an identity if the account was born from one, else the account itself: identities share one browser
// (so Continue-with-Google works), standalone accounts each keep their own profile.
// The connected marker is kept per entry, not per profile: accounts sharing an identity's browser connect and
// disconnect independently.

// Profile owner for an entry: an identity-born account shares its identity's browser, otherwise it owns itself.
// Single source of the sharing rule; every profile path, lock and server grouping resolves through this.
export const profileOwner = (capability: Capability): string =>
    capability.kind === "browser" ? ((capability.config as BrowserConfig).identity ?? capability.id) : capability.id;

// Chromium --user-data-dir for one profile owner (an identity id, or a standalone account's id).
export const sessionDir = (root: string, owner: string): string => statePath(root, ".intentic/local/browser/", owner);

// Chromium's hold on a profile: SingletonLock links to `<hostname>-<pid>` of the browser that has it open, beside the
// socket and cookie links that browser answers on. A clean exit removes all three; a browser killed along with its
// container leaves them behind.
const SINGLETON_LINKS = ["SingletonLock", "SingletonSocket", "SingletonCookie"] as const;

// The hostname a SingletonLock target names; undefined when the target isn't `<hostname>-<pid>`.
export const singletonHost = (target: string): string | undefined => {
    const dash = target.lastIndexOf("-");
    return dash > 0 && /^\d+$/.test(target.slice(dash + 1)) ? target.slice(0, dash) : undefined;
};

// sessionDir for a browser about to launch on it, first removing a lock a previous container left. Chromium clears a
// dead holder's lock only when the hostname matches, and a container's hostname is its id, new on every rebuild: a
// leftover lock refused the profile for good ("in use by another computer", exit 21). Another hostname can only be a
// container that is gone, since one container mounts /work at a time. A lock naming this host stays for Chromium, which
// checks whether that pid is still a live browser.
export const launchSessionDir = async (root: string, owner: string): Promise<string> => {
    const dir = sessionDir(root, owner);
    const target = await readlink(join(dir, "SingletonLock")).catch(undefinedIfMissing);
    const host = target === undefined ? undefined : singletonHost(target);
    if (host !== undefined && host !== hostname()) {
        for (const name of SINGLETON_LINKS) {
            await rm(join(dir, name), { force: true });
        }
    }
    return dir;
};

// The live browser on a profile, by pid: the one its SingletonLock names, if that process is still a browser started on
// this very directory. A pid alone is no proof, since a restarted container hands the same numbers out again.
export const profileHolder = async (dir: string): Promise<number | undefined> => {
    const target = await readlink(join(dir, "SingletonLock")).catch(undefinedIfMissing);
    if (target === undefined || singletonHost(target) !== hostname()) {
        return undefined;
    }
    const pid = Number(target.slice(target.lastIndexOf("-") + 1));
    // allow(silent-catch): no such process is a lock nobody holds any more, which Chromium clears itself
    const argv = (await readFile(`/proc/${String(pid)}/cmdline`, "utf8").catch(() => "")).split("\0");
    return argv.includes(`--user-data-dir=${dir}`) ? pid : undefined;
};

// Completed-login marker, kept outside the profile dir: a bare dir exists before any login and can't mean connected.
const markerPath = (root: string, id: string): string => statePath(root, ".intentic/local/browser/", `${id}.connected`);

// Profile owner's WebAuthn passkey store, beside the profile: one key per browser, shared and torn down with its
// accounts.
export const passkeyPath = (root: string, owner: string): string => statePath(root, ".intentic/local/browser/", `${owner}.passkeys.json`);

// Every copy store/json-file.ts set aside of a passkey store this build could not read (`.corrupt`, `.corrupt.<ms>`);
// private keys too, so each goes where the store goes. Suffixes, so a rename can carry each to the new owner.
const setAsidePasskeySuffixes = async (root: string, owner: string): Promise<string[]> => {
    const store = passkeyPath(root, owner);
    const names = (await readdir(dirname(store)).catch(undefinedIfMissing)) ?? [];
    return names.filter((name) => name.startsWith(`${basename(store)}.corrupt`)).map((name) => name.slice(basename(store).length));
};

export const hasSession = (root: string, id: string): boolean => existsSync(markerPath(root, id));

// Drops an empty marker beside the profile dir; ensures the parent dir exists first.
export const markConnected = async (root: string, id: string): Promise<void> => {
    const path = markerPath(root, id);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "");
    publishRuntimeChange("capabilities");
};

// Tears down a profile owner's whole session: profile, passkeys, and its own marker.
// For an identity this removes the shared browser; sibling accounts' markers clear via their own removal.
export const clearSession = async (root: string, id: string): Promise<void> => {
    await rm(sessionDir(root, id), { recursive: true, force: true });
    await rm(markerPath(root, id), { force: true });
    await rm(passkeyPath(root, id), { force: true });
    for (const suffix of await setAsidePasskeySuffixes(root, id)) {
        await rm(`${passkeyPath(root, id)}${suffix}`, { force: true });
    }
    publishRuntimeChange("capabilities");
};

// Renames a profile owner's whole session (dir, marker, passkeys) rather than removing it, carrying every cookie to the
// new name. A part that isn't there is skipped; one that won't move throws, or the rename would strand the login.
export const moveSession = async (root: string, from: string, to: string): Promise<void> => {
    for (const path of [sessionDir, markerPath, passkeyPath]) {
        await rename(path(root, from), path(root, to)).catch(undefinedIfMissing);
    }
    for (const suffix of await setAsidePasskeySuffixes(root, from)) {
        await rename(`${passkeyPath(root, from)}${suffix}`, `${passkeyPath(root, to)}${suffix}`);
    }
    publishRuntimeChange("capabilities");
};

// Disconnects one entry without touching the profile it lives in; an identity-born account's shared browser and
// siblings stay.
// Site-side logout, if wanted, is done by hand in that browser.
export const clearMarker = async (root: string, id: string): Promise<void> => {
    await rm(markerPath(root, id), { force: true });
    publishRuntimeChange("capabilities");
};

// Renames one entry's marker only; it stays connected, and the profile it borrows doesn't change.
// Counterpart to clearMarker, as moveSession is to clearSession.
export const moveMarker = async (root: string, from: string, to: string): Promise<void> => {
    await rename(markerPath(root, from), markerPath(root, to)).catch(undefinedIfMissing);
    publishRuntimeChange("capabilities");
};

// Persistent profile can't open twice; locked by owner, one lock covers every account in an identity's browser.
const profileLocks = new Set<string>();

export const isProfileOpen = (id: string): boolean => profileLocks.has(id);

export const acquireProfileLock = (id: string): boolean => {
    if (profileLocks.has(id)) {
        return false;
    }
    profileLocks.add(id);
    return true;
};

export const releaseProfileLock = (id: string): void => {
    profileLocks.delete(id);
};

// Ends one agent's browser on a profile, resolving once its process is gone; `reason` is what its agent is told.
export type EndBrowser = (reason: string) => Promise<void>;

// The agents' browsers on each profile. The lock above keeps an agent off a profile its owner has open; this is the
// other way round. An agent's browser lives as long as its turn, idle or not, so without it an agent that asked its
// owner to sign in, and waited, kept the owner's window from ever opening on that profile (2026-12-21).
const agentBrowsers = new Map<string, Set<EndBrowser>>();

const TAKEN_BY_OWNER = "its owner opened this browser in a window of their own, which closed it here; call again once they have closed that window";

// Registers an agent's browser on a profile until the returned release is called. One that came up as the owner took
// the profile is ended at once.
export const holdProfile = (id: string, end: EndBrowser): (() => void) => {
    const holders = agentBrowsers.get(id) ?? new Set<EndBrowser>();
    agentBrowsers.set(id, holders.add(end));
    if (isProfileOpen(id)) {
        void end(TAKEN_BY_OWNER);
    }
    return () => {
        holders.delete(end);
        if (holders.size === 0 && agentBrowsers.get(id) === holders) {
            agentBrowsers.delete(id);
        }
    };
};

// Ends every agent's browser on a profile, for its owner to open it. Called with the profile's lock held, which is what
// keeps an agent's next call from starting another.
export const endAgentBrowsers = async (id: string): Promise<void> => {
    await Promise.all([...(agentBrowsers.get(id) ?? [])].map((end) => end(TAKEN_BY_OWNER)));
};
