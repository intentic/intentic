import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceAppManager } from "@intentic/sandbox-contract/schemas/device-apps";
import { grantWith } from "../../device-testing.js";
import { ScopeError } from "../../policy.js";
import { sandboxRunsDir } from "../programs/artifacts.js";
import type { PlatformApp } from "./app-reading.js";
import { type AppLedger, fileLedger } from "./app-ledger.js";
import { appTools } from "./app-tools.js";
import { type AppsPlatform, createNativeApps } from "./native-apps.js";

// A computer's apps over a platform that is a list in memory: what installed_apps says of them, an install that
// remembers which app it made and from what, a removal that forgets it, and the switches each tool needs.

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "app-ledger-"));
});
afterEach(async () => await rm(dir, { recursive: true, force: true }));
// One for each computer: what it installed is remembered in its own file.
let ledgers = 0;
const newLedger = (): AppLedger => fileLedger(join(dir, `apps-${String((ledgers += 1))}.json`));

const appOf = (id: string, name: string, more: Partial<PlatformApp> = {}): PlatformApp => ({
    id,
    name,
    launch: { kind: "desktop-entry", file: `/apps/${id}.desktop`, id, argv: [id] },
    running: { paths: [`/usr/bin/${id}`], names: [] },
    ...more,
});

const fakePlatform = (start: PlatformApp[], managers: DeviceAppManager[] = ["flatpak", "debian"]) => {
    const launched: string[] = [];
    const state = { apps: [...start], launched };
    const platform: AppsPlatform = {
        os: "linux",
        read: async () => [...state.apps],
        running: async () => ({ paths: new Set(["/usr/bin/gimp"]), names: new Set(), flatpaks: new Set() }),
        launch: async (app) => {
            state.launched.push(app.id);
        },
        managers: async () => managers,
        installPlan: async (manager, pkg) => async (io) => {
            io.set({ phase: "install" });
            // A Flatpak's files say its package; a program a Debian package left in /opt says nothing.
            state.apps.push(manager === "flatpak" ? appOf(pkg, pkg, { package: { manager, id: pkg } }) : appOf(`opt-${pkg}`, pkg));
        },
        removePlan: (app, here) =>
            app.package !== undefined && here.includes(app.package.manager)
                ? async () => {
                      state.apps = state.apps.filter((entry) => entry.id !== app.id);
                  }
                : undefined,
    };
    return { platform, state };
};

test("installed apps say whether they run, where they came from, and whether they can be removed from here", async () => {
    const { platform } = fakePlatform([appOf("gimp", "GIMP", { package: { manager: "debian", id: "gimp" }, version: "2.10" }), appOf("tarball", "Tarball app")]);
    const apps = createNativeApps({ platform, ledger: newLedger() });
    expect(await apps.installed()).toEqual({
        os: "linux",
        managers: ["flatpak", "debian"],
        apps: [
            { id: "gimp", name: "GIMP", version: "2.10", running: true, package: { manager: "debian", id: "gimp" }, removable: true },
            { id: "tarball", name: "Tarball app", running: false, removable: false },
        ],
        jobs: [],
    });
});

test("an install remembers the app it made, its package and the listing it came from, and a removal forgets them", async () => {
    const { platform, state } = fakePlatform([]);
    const ledger = newLedger();
    const apps = createNativeApps({ platform, ledger });
    const job = await apps.install({ manager: "debian", package: "obsidian", name: "Obsidian", listing: "obsidian" });
    expect(job).toMatchObject({ op: "install", phase: "queued", package: { manager: "debian", id: "obsidian" }, listing: "obsidian" });
    await apps.idle();
    expect(apps.job(job.id)).toMatchObject({ phase: "done", app: "opt-obsidian" });
    // Its own files say nothing of its package; what the install remembered does.
    expect((await apps.installed()).apps).toEqual([
        { id: "opt-obsidian", name: "obsidian", running: false, package: { manager: "debian", id: "obsidian" }, listing: "obsidian", removable: true },
    ]);
    const removal = await apps.uninstall("opt-obsidian");
    expect(removal).toMatchObject({ op: "remove", app: "opt-obsidian", name: "obsidian" });
    await apps.idle();
    expect(apps.job(removal.id)?.phase).toBe("done");
    expect(state.apps).toEqual([]);
    expect((await ledger.read()).size).toBe(0);
});

// The installer finished before the cancel could stop it. What it made is taken out by that app's own removal; the app
// the owner already had, which the same package only updated, is theirs.
test("an install cancelled too late takes its app out again, and never one that was here before it", async () => {
    const gimp = appOf("org.gimp.GIMP", "GIMP", { package: { manager: "flatpak", id: "org.gimp.GIMP" } });
    for (const [start, left] of [
        [[], []],
        [[gimp], ["org.gimp.GIMP"]],
    ] as const) {
        const { platform, state } = fakePlatform([...start]);
        const apps = createNativeApps({
            platform: {
                ...platform,
                installPlan: async () => async () => {
                    state.apps = [gimp];
                    apps.cancel(job.id);
                },
            },
            ledger: newLedger(),
        });
        const job = await apps.install({ manager: "flatpak", package: "org.gimp.GIMP", name: "GIMP" });
        await apps.idle();
        expect(apps.job(job.id)?.phase).toBe("cancelled");
        expect(state.apps.map((app) => app.id)).toEqual([...left]);
    }
});

test("an install with a manager this computer lacks, or a removal nothing here can do, is refused before it starts", async () => {
    const { platform } = fakePlatform([appOf("tarball", "Tarball app")], ["flatpak"]);
    const apps = createNativeApps({ platform, ledger: newLedger() });
    await expect(apps.install({ manager: "winget", package: "GIMP.GIMP", name: "GIMP" })).rejects.toThrow("installs with flatpak, not winget");
    await expect(apps.uninstall("tarball")).rejects.toThrow("Tarball app cannot be removed from here");
    await expect(apps.uninstall("nope")).rejects.toThrow('No app "nope" is installed on this computer');
    expect((await apps.installed()).jobs).toEqual([]);
    const none = createNativeApps({ platform: fakePlatform([], []).platform, ledger: newLedger() });
    await expect(none.install({ manager: "flatpak", package: "org.gimp.GIMP", name: "GIMP" })).rejects.toThrow("no package manager this agent installs with");
});

test("the ledger is a file only this account reads, and an unreadable one remembers nothing", async () => {
    const path = join(dir, "kept.json");
    const gimp = { package: { manager: "winget", id: "GIMP.GIMP" }, listing: "gimp" } as const;
    await fileLedger(path).remember("win-0123456789abcdef", gimp);
    expect(await fileLedger(path).read()).toEqual(new Map([["win-0123456789abcdef", gimp]]));
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    await writeFile(path, "{ not json");
    expect((await fileLedger(path).read()).size).toBe(0);
});

const SANDBOX_URL = "https://sandbox-0123456789ab.example.com";

const toolsOver = (over: Partial<AppsPlatform> = {}) => {
    const { platform: fake, state } = fakePlatform([appOf("gimp", "GIMP")]);
    const platform = { ...fake, ...over };
    const apps = createNativeApps({ platform, ledger: newLedger() });
    const tools = new Map(appTools(() => SANDBOX_URL, () => apps).map((entry) => [entry.name, entry]));
    const call = async (name: string, args: unknown, scopes = grantWith(["programs"])) => {
        const found = tools.get(name);
        if (found === undefined) {
            throw new Error(`no tool ${name}`);
        }
        return await found.call(args, scopes);
    };
    return { call, apps, state };
};

// Reading what is installed is allowed under either switch; anything that changes the computer needs "Run programs".
test("reading the apps needs either switch, and opening, installing, removing or cancelling needs the programs one", async () => {
    const { call, state } = toolsOver();
    await expect(call("installed_apps", {}, grantWith([]))).rejects.toThrow(ScopeError);
    expect(await call("installed_apps", {}, grantWith(["shell"]))).toMatchObject({ isError: false });
    await expect(call("launch_app", { app: "gimp" }, grantWith(["shell"]))).rejects.toThrow(ScopeError);
    await expect(call("install_app", { manager: "flatpak", package: "org.gimp.GIMP", name: "GIMP" }, grantWith(["shell"]))).rejects.toThrow(ScopeError);
    await expect(call("uninstall_app", { app: "gimp" }, grantWith(["shell"]))).rejects.toThrow(ScopeError);
    await expect(call("cancel_app_job", { id: "job-0" }, grantWith(["shell"]))).rejects.toThrow(ScopeError);
    expect(await call("launch_app", { app: "gimp" })).toMatchObject({ isError: false });
    expect(state.launched).toEqual(["gimp"]);
});

test("an install answers its job at once, and app_job follows it to its end", async () => {
    const { call, apps } = toolsOver();
    const answer = await call("install_app", { manager: "flatpak", package: "org.gimp.GIMP", name: "GIMP", listing: "gimp" });
    const text = JSON.stringify(answer);
    const id = /job-[0-9a-f]{10}/.exec(text)?.[0] ?? "";
    expect(id).not.toBe("");
    await apps.idle();
    expect(JSON.stringify(await call("app_job", { id }))).toContain('\\"phase\\":\\"done\\"');
    await expect(call("app_job", { id: "job-gone" })).rejects.toThrow('No job "job-gone" on this computer');
    expect(await call("install_app", { manager: "flatpak", package: "bad id; rm -rf /", name: "GIMP" })).toMatchObject({ isError: true });
});

test("an installer this sandbox sent is run here, and the app it leaves is the one that was not there before", async () => {
    const opened: string[] = [];
    const { platform, state } = fakePlatform([appOf("updater", "Updater")]);
    const apps = createNativeApps({
        platform: {
            ...platform,
            filePlan: (file) => async (io) => {
                io.set({ phase: "waiting", waiting: "installer" });
                opened.push(file);
                // Its helper comes first and is not the app.
                state.apps.push(appOf("helper", "Tool Uninstaller"), appOf("tool", "Tool"));
            },
        },
        ledger: newLedger(),
    });
    const job = apps.installFile({ path: "/runs/setup.exe", name: "tool" });
    expect(job).toMatchObject({ op: "install", name: "tool", phase: "queued" });
    await apps.idle();
    expect(opened).toEqual(["/runs/setup.exe"]);
    expect(apps.job(job.id)).toMatchObject({ phase: "done", app: "tool" });
});

test("only a Windows installer out of this sandbox's own folder is run, and only under the programs switch", async () => {
    const opened: string[] = [];
    const { call, apps } = toolsOver({ filePlan: (file) => async () => void opened.push(file) });
    const runs = join(sandboxRunsDir(SANDBOX_URL), "installers", "0123456789ab");
    await mkdir(runs, { recursive: true });
    try {
        const setup = join(runs, "Tool Setup.exe");
        await writeFile(setup, "MZ");
        await writeFile(join(runs, "tool.sh"), "");
        const install = async (path: string, scopes = grantWith(["programs"])) => await call("install_app_file", { path, name: "Tool" }, scopes);
        await expect(install(setup, grantWith(["shell"]))).rejects.toThrow(ScopeError);
        await expect(install(join(runs, "..", "..", "..", "sandbox-other", "setup.exe"))).rejects.toThrow("is not a file this sandbox sent");
        await expect(install(join(runs, "tool.sh"))).rejects.toThrow("Only these are installed from a file here: .exe, .msi.");
        await expect(install(join(runs, "gone.msi"))).rejects.toThrow("send it again");
        expect(opened).toEqual([]);
        expect(await install(setup)).toMatchObject({ isError: false });
        await apps.idle();
        expect(opened).toEqual([setup]);
        // Linux and macOS install with a package manager.
        await expect(toolsOver().call("install_app_file", { path: setup, name: "Tool" })).rejects.toThrow("runs no installers sent to it");
    } finally {
        await rm(sandboxRunsDir(SANDBOX_URL), { recursive: true, force: true });
    }
});
