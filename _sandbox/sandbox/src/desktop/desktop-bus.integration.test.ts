import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { pollUntil } from "@intentic/base/async";
import { busAddress, desktopShellPrefix, ensureDesktopBus, programEnv, screenEnv } from "./desktop-bus.js";

/* The sandbox desktop's session and accessibility buses: what a program on the desktop is handed, and the buses
   themselves, started beside a real X server and gone with it. Display numbers outside the allocator's range (99..160),
   so nothing here meets a display the sandbox uses. */

const FAKE = { name: ":905", width: 1280, height: 800 };
const REAL = { name: ":906", width: 1280, height: 800 };

describe("what a program on the desktop is handed", () => {
    let server: Server | undefined;
    afterEach(async () => {
        await new Promise<void>((resolve) => (server === undefined ? resolve() : server.close(() => resolve())));
        server = undefined;
        rmSync("/tmp/.intentic-desktop-905", { recursive: true, force: true });
    });

    test("only the display while no session bus runs", () => {
        expect(programEnv(FAKE)).toEqual({ DISPLAY: ":905" });
        expect(desktopShellPrefix(FAKE)).toBe("DISPLAY=:905");
    });

    // A bus already answering (one a previous daemon life left) is found, not started again.
    test.skipIf(!existsSync("/usr/bin/dbus-daemon"))("the display and its session bus once the bus is found answering", async () => {
        mkdirSync("/tmp/.intentic-desktop-905", { recursive: true });
        const listening = createServer();
        server = listening;
        await new Promise<void>((resolve) => listening.listen("/tmp/.intentic-desktop-905/bus", resolve));
        expect(await ensureDesktopBus(FAKE)).toBe(true);
        expect(programEnv(FAKE)).toEqual({ DISPLAY: ":905", DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/.intentic-desktop-905/bus" });
        expect(desktopShellPrefix(FAKE)).toBe("DISPLAY=:905 DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/.intentic-desktop-905/bus");
    });

    test("the desktop's own driver keeps a cua-driver the process names", () => {
        expect(screenEnv(FAKE, { INTENTIC_CUA_DRIVER: "/elsewhere/cua-driver", PATH: "/bin" })).toMatchObject({ DISPLAY: ":905", INTENTIC_CUA_DRIVER: "/elsewhere/cua-driver", PATH: "/bin" });
    });
});

const canRun = ["/usr/bin/Xvfb", "/usr/bin/dbus-daemon", "/usr/bin/xprop"].every((path) => existsSync(path));
const withAtSpi = existsSync("/usr/libexec/at-spi-bus-launcher");

const rootProperty = (name: string): string =>
    spawnSync("/usr/bin/xprop", ["-root", name], { env: { ...process.env, DISPLAY: REAL.name }, encoding: "utf8" }).stdout;

describe.skipIf(!canRun)("the buses beside a real X server", () => {
    let xvfb: ChildProcess | undefined;
    afterAll(() => {
        xvfb?.kill();
        rmSync("/tmp/.intentic-desktop-906", { recursive: true, force: true });
    });

    test("start once, publish the accessibility bus on the root window, and go when the display goes", async () => {
        const started = spawn("/usr/bin/Xvfb", [REAL.name, "-screen", "0", "1280x800x24", "-nolisten", "tcp"], { stdio: "ignore" });
        xvfb = started;
        expect(await pollUntil(() => existsSync("/tmp/.X11-unix/X906"), { intervalMs: 50, timeoutMs: 5_000 })).toBe(true);

        expect(await ensureDesktopBus(REAL)).toBe(true);
        // A second ask finds the one running rather than starting another.
        expect(await ensureDesktopBus(REAL)).toBe(true);
        expect(programEnv(REAL).DBUS_SESSION_BUS_ADDRESS).toBe(busAddress(REAL));
        if (withAtSpi) {
            expect(await pollUntil(() => rootProperty("AT_SPI_BUS").includes("/tmp/.intentic-desktop-906/at-spi/bus_906"), { intervalMs: 100, timeoutMs: 5_000 })).toBe(true);
        }

        started.kill();
        expect(await pollUntil(() => !existsSync("/tmp/.intentic-desktop-906/bus"), { intervalMs: 100, timeoutMs: 10_000 })).toBe(true);
        const left = spawnSync("pgrep", ["-f", "intentic-desktop-906"], { encoding: "utf8" }).stdout.trim();
        expect(left).toBe("");
        // A real X server, two buses and their teardown: about 0.4 s here, with each wait above allowed up to 10 s.
    }, 30_000);
});
