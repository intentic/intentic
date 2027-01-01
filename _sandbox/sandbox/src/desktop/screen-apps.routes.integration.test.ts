import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { call } from "@orpc/server";
import { waitFor } from "@intentic/testing/bun";
import type { OrpcContext } from "../app-env.js";
import { errorCode } from "../harness/route-client.testing.js";
import { createScreenAppsRoutes } from "./screen-apps.routes.js";
import { launchScreenApp, ScreenAppRefusal, type ScreenAppsPlace } from "./screen-apps.js";
import { toolActor } from "../auth/actor.js";

/* What Intentic OS's launcher reads from a sandbox and the press that starts one of its apps, over a sandbox of fixture
   files: the desktop entries of a user, a Flatpak export and the system, their icons, a screen socket that is there or
   not, and an `on-screen` that records what it was asked to run and then ends or keeps running as the app would. */

const dir = mkdtempSync(join(tmpdir(), "screen-apps-"));
const userData = join(dir, "home/.local/share");
const flatpak = join(dir, "flatpak/exports/share");
const system = join(dir, "usr/share");
const socket = join(dir, "screen/wayland-0");
const asked = join(dir, "asked");
// There once the test lets the app called Brief end.
const briefMayEnd = join(dir, "brief-may-end");
const OWN_BROWSER_APP = "_browser";
const browser = join(dir, "ms-playwright/chromium-1200/chrome-linux/chrome");
// A PNG's signature is enough for an <img> to be told what it is; nothing here decodes it.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>';

const write = (path: string, content: string | Buffer): void => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
};
const entry = (lines: string): string => `[Desktop Entry]\nType=Application\n${lines}\n`;

// An on-screen standing in for bin/on-screen: says what it was given, then ends as the app it stands for would.
const onScreen = join(dir, "on-screen");
write(
    onScreen,
    `#!/bin/sh
printf '%s\\n' "$$" "$@" > "${asked}.$$" && mv "${asked}.$$" "${asked}"
case "$1" in
    */refused) echo "on-screen: refusing --ignore-gpu-blocklist: it overrides the browser's GPU safety list." >&2; exit 64 ;;
    */handed-over) exit 0 ;;
    */x-only) echo "Error: cannot open display: " >&2; exit 1 ;;
    --x11) exit 0 ;;
    */brief) while [ ! -e "${briefMayEnd}" ]; do sleep 0.05; done; exit 3 ;;
esac
# A browser already running on its profile takes the link as a new tab, and the process started for it ends at once.
case "$2" in https://handed.example/*) exit 0 ;; esac
exec sleep 30
`,
);
chmodSync(onScreen, 0o755);

write(join(system, "applications/org.example.Calc.desktop"), entry("Name=Calculator\nGenericName=Calculator\nIcon=org.example.Calc\nExec=/opt/calc/calc %U"));
write(join(system, "icons/hicolor/64x64/apps/org.example.Calc.png"), PNG);
write(join(system, "applications/draw.desktop"), entry("Name=Draw\nComment=Draw pictures\nIcon=draw\nExec=/opt/draw/run --class=%c"));
write(join(system, "icons/hicolor/scalable/apps/draw.svg"), SVG);
write(join(system, "applications/big.desktop"), entry("Name=Big icon\nIcon=big\nExec=/opt/big/run"));
write(join(system, "icons/hicolor/128x128/apps/big.png"), Buffer.alloc(200 * 1024));
write(join(system, "applications/htop.desktop"), entry("Name=Htop\nExec=htop\nTerminal=true\nIcon=htop"));
write(join(system, "applications/openbox.desktop"), entry("Name=Openbox\nExec=openbox\nNoDisplay=true"));
write(join(system, "applications/gvim.desktop"), entry("Name=GVim\nTryExec=intentic-no-such-program\nExec=gvim -f %F"));
write(join(system, "applications/refused.desktop"), entry("Name=Refused\nExec=/opt/refused"));
write(join(system, "applications/handed-over.desktop"), entry("Name=Handed over\nExec=/opt/handed-over"));
// Two more, in a directory of their own so the list above stays the launcher's.
const more = join(dir, "more/share");
write(join(more, "applications/x-only.desktop"), entry("Name=X only\nExec=/opt/x-only --now"));
write(join(more, "applications/brief.desktop"), entry("Name=Brief\nExec=/opt/brief"));
write(join(system, "applications/kde/viewer.desktop"), entry("Name=Viewer\nExec=/opt/viewer\nIcon=/opt/viewer/viewer.xpm"));
// The user took Draw off their launcher, and the Flatpak brings a browser of its own.
write(join(userData, "applications/draw.desktop"), entry("Name=Draw\nExec=/opt/draw/run\nHidden=true"));
write(join(flatpak, "applications/com.brave.Browser.desktop"), entry("Name=Brave\nIcon=com.brave.Browser\nExec=/usr/bin/brave-browser %U"));
write(join(flatpak, "icons/hicolor/128x128/apps/com.brave.Browser.png"), PNG);
write(browser, "");
write(join(dirname(browser), "product_logo_48.png"), PNG);

const place: ScreenAppsPlace = {
    socket,
    dataDirs: [userData, flatpak, system],
    onScreen,
    ownBrowser: async () => browser,
    path: "/usr/bin:/bin",
    earlyExitMs: 50,
};
const routes = createScreenAppsRoutes(() => place);
// Watched for as long as it takes, for the apps that end at once: a loaded machine can take a while to run one.
const patient: ScreenAppsPlace = { ...place, earlyExitMs: 20_000 };
const patientRoutes = createScreenAppsRoutes(() => patient);
const context: OrpcContext = { headers: new Headers(), method: "GET", url: "/system/screen/apps", actor: toolActor("loopback") };
const pngUrl = `data:image/png;base64,${PNG.toString("base64")}`;

let server: Server | undefined;
const drawing = async (on: boolean): Promise<void> => {
    if (on && server === undefined) {
        mkdirSync(dirname(socket), { recursive: true });
        const listening = createServer();
        await new Promise<void>((resolve) => listening.listen(socket, resolve));
        server = listening;
    } else if (!on && server !== undefined) {
        const closing = server;
        server = undefined;
        await new Promise<void>((resolve) => closing.close(() => resolve()));
    }
};
const started: number[] = [];
// The pid the stand-in on-screen ran as and what it was given to run, once it says so; the next start says it afresh.
const lastAsked = async () => {
    await waitFor(() => expect(existsSync(asked)).toBe(true), { timeout: 20_000 });
    const [pid = "", ...argv] = readFileSync(asked, "utf8").trimEnd().split("\n");
    rmSync(asked);
    started.push(Number(pid));
    return { pid: Number(pid), argv };
};

afterEach(async () => {
    await drawing(false);
    rmSync(asked, { force: true });
});

afterAll(() => {
    for (const pid of started) {
        try {
            process.kill(-pid, "SIGKILL");
        } catch {
            // already gone
        }
    }
    rmSync(dir, { recursive: true, force: true });
});

test("lists the apps a launcher shows, each with its icon, the sandbox's own Chromium first, and whether it may draw", async () => {
    const off = await call(routes.screenApps, undefined, { context });
    expect(off.drawing).toBe(false);
        expect(off.apps).toEqual([
        { id: OWN_BROWSER_APP, name: "Chromium", note: "This sandbox's web browser", icon: pngUrl, drivable: true },
        { id: "big", name: "Big icon", note: null, icon: null, drivable: false },
        { id: "com.brave.Browser", name: "Brave", note: null, icon: pngUrl, drivable: true },
        { id: "org.example.Calc", name: "Calculator", note: "Calculator", icon: pngUrl, drivable: false },
        { id: "handed-over", name: "Handed over", note: null, icon: null, drivable: false },
        { id: "refused", name: "Refused", note: null, icon: null, drivable: false },
        { id: "kde-viewer", name: "Viewer", note: null, icon: null, drivable: false },
    ]);
    // A web link goes to the first browser listed: the sandbox's own, ahead of the Flatpak's Brave.
    expect(off.browser).toBe(OWN_BROWSER_APP);
    await drawing(true);
    expect(await call(routes.screenApps, undefined, { context })).toMatchObject({ drawing: true, reason: null });
});

test("an SVG icon is carried as one, and a Chromium with an entry of its own is not offered twice", async () => {
    const svgPlace: ScreenAppsPlace = { ...place, dataDirs: [system] };
    write(join(dir, "chromium/applications/chromium.desktop"), entry("Name=Chromium\nIcon=draw\nExec=/usr/bin/chromium %U"));
    const listed = await call(createScreenAppsRoutes(() => ({ ...svgPlace, dataDirs: [join(dir, "chromium"), system] })).screenApps, undefined, { context });
    expect(listed.apps.filter((app) => app.name === "Chromium")).toEqual([
        { id: "chromium", name: "Chromium", note: null, icon: `data:image/svg+xml;base64,${Buffer.from(SVG).toString("base64")}`, drivable: true },
    ]);
    expect(listed.browser).toBe("chromium");
    // Without the user's copy hiding it, Draw is listed, from the system's entry.
    const unhidden = await call(createScreenAppsRoutes(() => svgPlace).screenApps, undefined, { context });
    expect(unhidden.apps.find((app) => app.id === "draw")).toMatchObject({ name: "Draw", note: "Draw pictures" });
    // The sandbox's own Chromium is still offered there; without it no app listed is a browser, and none is named.
    expect(unhidden.browser).toBe(OWN_BROWSER_APP);
    const noBrowser = await call(createScreenAppsRoutes(() => ({ ...svgPlace, ownBrowser: async () => undefined })).screenApps, undefined, { context });
    expect(noBrowser.browser).toBeNull();
});

test("a launch while the sandbox may not draw is refused with the sentence the owner reads, and starts nothing", async () => {
    const refused = call(routes.launchScreenApp, { id: "org.example.Calc" }, { context });
    await expect(refused).rejects.toThrow("This sandbox can't show windows on this computer's screen now");
    expect(await errorCode(refused)).toBe("PRECONDITION_FAILED");
    expect(existsSync(asked)).toBe(false);
});

test("a launch starts the entry's command through on-screen, field codes filled, and leaves it running", async () => {
    await drawing(true);
    expect(await call(routes.launchScreenApp, { id: "org.example.Calc" }, { context })).toEqual({ ok: true });
    const calc = await lastAsked();
    expect(calc.argv).toEqual(["/opt/calc/calc"]);
    expect(() => process.kill(calc.pid, 0)).not.toThrow();
    await call(routes.launchScreenApp, { id: OWN_BROWSER_APP }, { context });
    expect((await lastAsked()).argv).toEqual([browser]);
});

test("a launch starts through an on-screen no one may execute, as the published image carries it", async () => {
    await drawing(true);
    chmodSync(onScreen, 0o644);
    try {
        expect(await launchScreenApp(place, "org.example.Calc")).toEqual({ group: expect.any(Number) });
        expect((await lastAsked()).argv).toEqual(["/opt/calc/calc"]);
    } finally {
        chmodSync(onScreen, 0o755);
    }
});

test("an app that hands its window over and ends cleanly is a launch; one that ends refusing says its last words", async () => {
    await drawing(true);
    expect(await launchScreenApp(patient, "handed-over")).toEqual({ group: undefined });
    const refused = call(patientRoutes.launchScreenApp, { id: "refused" }, { context });
    await expect(refused).rejects.toThrow("Refused ended as it started: on-screen: refusing --ignore-gpu-blocklist");
    expect(await errorCode(refused)).toBe("BAD_GATEWAY");
});

test("an app that ends before the daemon has let go of its log is seen to end", async () => {
    await drawing(true);
    const handle = await open(browser, "r");
    const files = Object.getPrototypeOf(handle) as { close: () => Promise<void> };
    await handle.close();
    const close = files.close;
    const slow = jest.spyOn(files, "close").mockImplementation(async function (this: unknown) {
        await close.call(this);
        await new Promise((resolve) => setTimeout(resolve, 500));
    });
    try {
        expect(await launchScreenApp({ ...place, earlyExitMs: 2_000 }, "handed-over")).toEqual({ group: undefined });
    } finally {
        slow.mockRestore();
    }
});

test("an app that finds no X display is started again with one of its own, where this image has one to give", async () => {
    await drawing(true);
    const plain = { ...patient, dataDirs: [more] };
    await expect(launchScreenApp(plain, "x-only")).rejects.toThrow("X only ended as it started: Error: cannot open display:");
    expect((await lastAsked()).argv).toEqual(["/opt/x-only", "--now"]);
    const bin = join(dir, "x11-bin");
    for (const program of ["xwayland-satellite", "Xwayland"]) {
        write(join(bin, program), "");
        chmodSync(join(bin, program), 0o755);
    }
    expect(await launchScreenApp({ ...plain, path: `${bin}:${plain.path}` }, "x-only")).toEqual({ group: undefined });
    expect((await lastAsked()).argv).toEqual(["--x11", "/opt/x-only", "--now"]);
});

test("an app that ends after it started says so, and whether it failed", async () => {
    await drawing(true);
    const ended = Promise.withResolvers<[number, boolean]>();
    const { group } = await launchScreenApp({ ...place, dataDirs: [more] }, "brief", { exited: (...said) => ended.resolve(said) });
    expect((await lastAsked()).pid).toBe(Number(group));
    write(briefMayEnd, "");
    expect(await ended.promise).toEqual([Number(group), true]);
});

test("a web link opens in a browser as its last argument; a running one takes it and the start ends cleanly", async () => {
    await drawing(true);
    const page = "https://example.com/a?q=$(id)&b='1'#top";
    expect(await call(routes.launchScreenApp, { id: OWN_BROWSER_APP, url: page }, { context })).toEqual({ ok: true });
    // As given, one argument: spawn has no shell.
    expect((await lastAsked()).argv).toEqual([browser, page]);
    // The Flatpak's Brave is a browser too, and an entry's own arguments come first.
    await call(routes.launchScreenApp, { id: "com.brave.Browser", url: "http://example.com/" }, { context });
    expect((await lastAsked()).argv).toEqual(["/usr/bin/brave-browser", "http://example.com/"]);
    // Chromium already open on the profile: the second process hands the link over and exits 0 at once.
    expect(await launchScreenApp(patient, OWN_BROWSER_APP, { url: "https://handed.example/doc" })).toEqual({ group: undefined });
    expect((await lastAsked()).argv).toEqual([browser, "https://handed.example/doc"]);
});

test("a web link handed to an app that is no browser, or one that is no http or https link, is refused and starts nothing", async () => {
    await drawing(true);
    const calc = call(routes.launchScreenApp, { id: "org.example.Calc", url: "https://example.com/" }, { context });
    await expect(calc).rejects.toThrow("Calculator doesn't open web pages: a link opens in this sandbox's browser.");
    expect(await errorCode(calc)).toBe("BAD_REQUEST");
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "--user-data-dir=/tmp/x", "chrome://settings"]) {
        expect(await errorCode(call(routes.launchScreenApp, { id: OWN_BROWSER_APP, url }, { context }))).toBe("BAD_REQUEST");
    }
    // Past the route too: what becomes the browser's argument is checked where it is made.
    await expect(launchScreenApp(place, OWN_BROWSER_APP, { url: "--enable-unsafe-webgpu" })).rejects.toThrow(ScreenAppRefusal);
    expect(existsSync(asked)).toBe(false);
});

test("an app this sandbox does not list, a hidden one included, is not found", async () => {
    await drawing(true);
    for (const id of ["htop", "draw", "gvim", "no-such-app"]) {
        const missing = call(routes.launchScreenApp, { id }, { context });
        expect(await errorCode(missing)).toBe("NOT_FOUND");
    }
    expect(existsSync(asked)).toBe(false);
});
