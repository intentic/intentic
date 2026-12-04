import type { RunAnswer, Runner, RunRequest } from "../../run.js";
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
        await expect(linuxDesktop(answering({ "loginctl show-user": { exitCode: null, missing: true } }), "1000")()).resolves.toBe("ready");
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
    const desktop = linuxDesktop(runner, "1000", () => now);
    await expect(desktop()).resolves.toBe("starting");
    now += SETTLE_MS;
    await expect(desktop()).resolves.toBe("ready");
    // A target that comes up is ready at once, whatever the time.
    const fresh = linuxDesktop(runner, "1000", () => now);
    target = "active";
    await expect(fresh()).resolves.toBe("ready");
});
