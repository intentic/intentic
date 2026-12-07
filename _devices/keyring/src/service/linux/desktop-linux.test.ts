import { advanceTimersByTimeAsync, realYield } from "@intentic/testing/bun";
import type { RunAnswer, Runner, RunRequest } from "../../run.js";
import type { FolderWatcher, WatchFolder } from "../path-watch.js";
import { desktopOf, type DesktopFacts, linuxDesktop, propertiesOf, readDesktopFacts, SETTLE_MS } from "./desktop-linux.js";

/* Whether the session helper, started at boot before anyone signed in, may put its sign-in proof up yet: only once the
   person's own session is active at this computer's screen and its desktop (with the polkit agent) is up. loginctl and
   systemctl are fakes here. */

const SESSION = { id: "2", active: true, remote: false, ageMs: 1000 };
const GNOME: DesktopFacts = { session: SESSION, graphicalTarget: true };

describe("the desktop, as the helper reads it before asking", () => {
    test("is away while nobody is signed in at the screen, or their session is remote or in the background", () => {
        expect(desktopOf({ session: undefined, graphicalTarget: false }, 0)).toBe("away");
        expect(desktopOf({ ...GNOME, session: { ...SESSION, active: false } }, 60_000)).toBe("away");
        expect(desktopOf({ ...GNOME, session: { ...SESSION, remote: true } }, 60_000)).toBe("away");
    });

    test("is starting from sign-in until the desktop reaches graphical-session.target, its polkit agent with it", () => {
        expect(desktopOf({ ...GNOME, graphicalTarget: false }, 2_000)).toBe("starting");
        expect(desktopOf(GNOME, 0)).toBe("ready");
    });

    test("is taken as up a while after sign-in on a desktop that never reaches the target (startx from a console, too)", () => {
        expect(desktopOf({ ...GNOME, graphicalTarget: false }, SETTLE_MS - 1)).toBe("starting");
        expect(desktopOf({ ...GNOME, graphicalTarget: false }, SETTLE_MS)).toBe("ready");
    });

    test("reads loginctl's KEY=VALUE lines", () => {
        expect(propertiesOf("Active=yes\nRemote=no\nType=wayland\n")).toEqual(
            new Map([
                ["Active", "yes"],
                ["Remote", "no"],
                ["Type", "wayland"],
            ]),
        );
        expect(propertiesOf("Display=\n").get("Display")).toBe("");
    });
});

// loginctl and systemctl as `said` answers them, by the command and its first argument.
const answering =
    (said: Record<string, Partial<RunAnswer>>, asked: RunRequest[] = []): Runner =>
    (request) => {
        asked.push(request);
        const key = `${request.command} ${request.args[0] === "--user" ? (request.args[2] ?? "") : (request.args[0] ?? "")}`;
        return Promise.resolve({ exitCode: 0, stdout: "", stderr: "", timedOut: false, missing: false, startError: undefined, ...said[key] });
    };

const BOOTED_US = 131_226_145n;

describe("reading the facts", () => {
    test("asks logind for the user's graphical session and the user manager for its target", async () => {
        const asked: RunRequest[] = [];
        const runner = answering(
            {
                "loginctl show-user": { stdout: "Display=2\n" },
                "loginctl show-session": { stdout: `Active=yes\nRemote=no\nTimestampMonotonic=${String(BOOTED_US)}\n` },
                "systemctl graphical-session.target": { stdout: "active\n" },
            },
            asked,
        );
        expect(await readDesktopFacts(runner, "1000", () => BOOTED_US + 5_000_000n)).toEqual({ session: { id: "2", active: true, remote: false, ageMs: 5000 }, graphicalTarget: true });
        expect(asked[0]?.args).toEqual(["show-user", "1000", "--property=Display"]);
        expect(asked[1]?.args.slice(0, 2)).toEqual(["show-session", "2"]);
    });

    test("finds no session where the user has none yet (a lingering user manager at boot), and asks nothing more", async () => {
        const asked: RunRequest[] = [];
        expect(await readDesktopFacts(answering({ "loginctl show-user": { stdout: "Display=\n" } }, asked), "1000")).toEqual({ session: undefined, graphicalTarget: false });
        expect(asked).toHaveLength(1);
    });

    test("cannot say without logind, and the helper then asks as it always did", async () => {
        expect(await readDesktopFacts(answering({ "loginctl show-user": { exitCode: null, missing: true } }), "1000")).toBeUndefined();
        expect(await readDesktopFacts(answering({ "loginctl show-user": { exitCode: 1, stderr: "Failed to connect to bus" } }), "1000")).toBeUndefined();
        await expect(linuxDesktop(answering({ "loginctl show-user": { exitCode: null, missing: true } }), "1000", { folders: [] }).read()).resolves.toBe("ready");
    });
});

test("a session without the target counts its time from sign-in, or from first being seen where logind does not say", async () => {
    let now = 1_000_000;
    let target = "inactive";
    const runner: Runner = (request) =>
        answering({
            "loginctl show-user": { stdout: "Display=3\n" },
            "loginctl show-session": { stdout: "Active=yes\nRemote=no\n" },
            "systemctl graphical-session.target": { stdout: `${target}\n` },
        })(request);
    const desktop = linuxDesktop(runner, "1000", { now: () => now, folders: [] });
    await expect(desktop.read()).resolves.toBe("starting");
    now += SETTLE_MS;
    await expect(desktop.read()).resolves.toBe("ready");
    // A target that comes up is ready at once, whatever the time.
    const fresh = linuxDesktop(runner, "1000", { now: () => now, folders: [] });
    target = "active";
    await expect(fresh.read()).resolves.toBe("ready");
});

/* WHEN IT IS READ AGAIN: when logind rewrites a state file, and while a desktop is starting, when its target is reached
   or SETTLE_MS has passed; never on a timer while nobody is signed in. The folders are fakes here. */

// Folders as a test changes them: `change(dir)` tells whoever watches `dir`.
const fakeFolders = (unwatchable: readonly string[] = []) => {
    const listeners = new Map<string, (name: string | null) => void>();
    const folder: WatchFolder = (dir, listener): FolderWatcher => {
        if (unwatchable.includes(dir)) {
            throw Object.assign(new Error("EACCES"), { code: "EACCES" });
        }
        listeners.set(dir, listener);
        return { close: () => listeners.delete(dir), on: () => undefined };
    };
    return { folder, listeners, change: (dir: string, name = "2") => listeners.get(dir)?.(name) };
};

const AWAY = { "loginctl show-user": { stdout: "Display=\n" } } as const satisfies Record<string, Partial<RunAnswer>>;

const settles = async (promise: Promise<void>): Promise<boolean> => {
    let done = false;
    void promise.then(() => {
        done = true;
    });
    await realYield();
    return done;
};

describe("following the desktop", () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    test("while nobody is signed in, waits for logind to change a state file, however long that takes", async () => {
        const folders = fakeFolders();
        const asked: RunRequest[] = [];
        const desktop = linuxDesktop(answering(AWAY, asked), "1000", { folders: ["/run/systemd/users", "/run/systemd/sessions"], folder: folders.folder });
        const changes = desktop.changes();
        expect([...folders.listeners.keys()]).toEqual(["/run/systemd/users", "/run/systemd/sessions"]);
        await expect(desktop.read()).resolves.toBe("away");
        const next = changes.next("away");
        await advanceTimersByTimeAsync(24 * 60 * 60_000);
        expect(await settles(next)).toBe(false);
        expect(asked).toHaveLength(1);
        folders.change("/run/systemd/sessions");
        expect(await settles(next)).toBe(true);
        changes.close();
        expect(folders.listeners.size).toBe(0);
    });

    test("a change that lands while the desktop is being read is not missed", async () => {
        const folders = fakeFolders();
        const desktop = linuxDesktop(answering(AWAY), "1000", { folders: ["/run/systemd/users"], folder: folders.folder });
        const changes = desktop.changes();
        folders.change("/run/systemd/users", "1000");
        expect(await settles(changes.next("away"))).toBe(true);
        // Told once: the next wait waits again.
        expect(await settles(changes.next("away"))).toBe(false);
        changes.close();
    });

    test("while the desktop is starting, wakes once graphical-session.target is reached, asking about nothing else", async () => {
        let target = "inactive";
        const asked: RunRequest[] = [];
        const runner: Runner = (request) =>
            answering(
                {
                    "loginctl show-user": { stdout: "Display=3\n" },
                    "loginctl show-session": { stdout: "Active=yes\nRemote=no\n" },
                    "systemctl graphical-session.target": { stdout: `${target}\n` },
                },
                asked,
            )(request);
        const desktop = linuxDesktop(runner, "1000", { now: Date.now, folders: [] });
        await expect(desktop.read()).resolves.toBe("starting");
        const changes = desktop.changes();
        const next = changes.next("starting");
        asked.length = 0;
        await advanceTimersByTimeAsync(3_000);
        expect(await settles(next)).toBe(false);
        expect(asked.map((request) => request.args.join(" "))).toEqual(Array.from({ length: 3 }, () => "--user is-active graphical-session.target"));
        target = "active";
        await advanceTimersByTimeAsync(1_000);
        expect(await settles(next)).toBe(true);
        changes.close();
    });

    test("a desktop that never reaches the target is read again once SETTLE_MS has passed since sign-in", async () => {
        const runner = answering({
            "loginctl show-user": { stdout: "Display=3\n" },
            "loginctl show-session": { stdout: "Active=yes\nRemote=no\n" },
            "systemctl graphical-session.target": { stdout: "inactive\n" },
        });
        const desktop = linuxDesktop(runner, "1000", { now: Date.now, folders: [] });
        await expect(desktop.read()).resolves.toBe("starting");
        const changes = desktop.changes();
        const next = changes.next("starting");
        await advanceTimersByTimeAsync(SETTLE_MS - 1_000);
        expect(await settles(next)).toBe(false);
        await advanceTimersByTimeAsync(1_000);
        expect(await settles(next)).toBe(true);
        changes.close();
    });

    test("where logind's folders cannot be watched at all, a desktop nobody is at is read again every 5 s, as before", async () => {
        const folders = fakeFolders(["/run/systemd/users", "/run/systemd/sessions", "/run/systemd", "/run", "/"]);
        const desktop = linuxDesktop(answering(AWAY), "1000", { folders: ["/run/systemd/users", "/run/systemd/sessions"], folder: folders.folder });
        const changes = desktop.changes();
        const next = changes.next("away");
        await advanceTimersByTimeAsync(4_999);
        expect(await settles(next)).toBe(false);
        await advanceTimersByTimeAsync(1);
        expect(await settles(next)).toBe(true);
        changes.close();
    });

    test("stops waiting when the helper stops", async () => {
        const folders = fakeFolders();
        const desktop = linuxDesktop(answering(AWAY), "1000", { folders: ["/run/systemd/users"], folder: folders.folder });
        const changes = desktop.changes();
        const stop = new AbortController();
        const next = changes.next("away", stop.signal);
        stop.abort();
        expect(await settles(next)).toBe(true);
        changes.close();
    });
});
