import type { ExtensionProblem } from "@intentic/sandbox-contract/protocol/raw/extension-problems";
import type { AppPlaceInfo } from "@intentic/sandbox-contract/schemas/native-apps";
import { AppRefusal, type FixStarter } from "../source.js";
import type { AptRunner } from "./apt.js";
import type { CatalogApp } from "./linux-catalog.js";
import type { ReadApp } from "./installed.js";
import { parseDep11, type ArchiveLookup } from "./archive/archive.js";
import { createLinuxApps, type LinuxApps } from "./linux-apps.js";
import type { KeptInstall, KeptInstalls } from "./kept-installs.js";
import type { LinuxAppsSystem } from "./linux-system.js";
import type { OpenOptions } from "./open.js";
import type { ProcessInfo } from "./system.js";

const SANDBOX: readonly AppPlaceInfo[] = [{ place: "sandbox", label: "This sandbox", os: "linux", online: true }];

const listing = (id: string, name: string, debian: string | undefined, sandbox: CatalogApp["sandbox"] = { desktop: [id] }): CatalogApp => ({
    id,
    name,
    summary: name,
    category: "tools",
    mark: { color: "#123456" },
    builds: ["linux"],
    packages: debian === undefined ? { flatpak: `org.example.${id}` } : { debian },
    sandbox,
});

const ran = (verdict: "works" | "broken"): CatalogApp["sandbox"] => ({ checked: [{ at: "2026-12-21", on: "Debian trixie", host: "cpu", verdict }] });

const CATALOG: readonly CatalogApp[] = [
    listing("gimp", "GIMP", "gimp", { desktop: ["gimp"], ...ran("works") }),
    listing("vlc", "VLC media player", "vlc", { desktop: ["vlc"], ...ran("broken") }),
    listing("racer", "Racer", "racer", { desktop: ["racer"], needs: ["gpu"] }),
    listing("notes", "Notes", "notes"),
    listing("chatty", "Chatty", undefined),
    // Its maker's own package, by a name a recipe has.
    listing("discord", "Discord", undefined, { desktop: ["discord"], vendor: { package: "discord", from: { kind: "url", url: "https://discord.com/api/download" } }, args: ["--small"] }),
];

const entry = (id: string, name: string): ReadApp => ({
    entry: { id, name, note: null, icon: null, argv: [`/usr/bin/${id}`] },
    file: `/usr/share/applications/${id}.desktop`,
    text: "[Desktop Entry]\n",
    icon: null,
});

// What is kept of the apps installed from a file, without the files.
const keptInMemory = (kept: Map<string, KeptInstall>): KeptInstalls => {
    const placed = new Set<string>();
    return {
        list: async () => kept,
        fileOf: (id) => `/history/app-installs/${id}`,
        keep: async (id, install) => {
            kept.set(id, { ...install, keptAt: "2026-12-27T00:00:00.000Z" });
            placed.add(id);
        },
        forget: async (ids) => ids.forEach((id) => kept.delete(id)),
        placedHere: async () => placed,
        place: async (id) => void placed.add(id),
    };
};

// A sandbox in memory: dpkg's packages, the entries they put down, and every apt call made.
const fakeSystem = (extra: Partial<LinuxAppsSystem> = {}) => {
    const installed = new Map<string, string>([["xterm", "XTerm"]]);
    const declared = new Set<string>();
    const kept = new Map<string, KeptInstall>();
    const calls: string[] = [];
    const agents: ExtensionProblem[] = [];
    const start: FixStarter = async (failure) => {
        agents.push(failure);
        return { conversation: "conv-fix" };
    };
    const opened: { argv: readonly string[]; options: OpenOptions }[] = [];
    const onScreen: string[] = [];
    let published = 0;
    const apt: AptRunner = (args) => {
        const said = args.join(" ");
        calls.push(said);
        const name = args.at(-1) ?? "";
        if (args[0] === "install" && !args.includes("--print-uris") && !args.includes("--download-only")) {
            const vendor = /intentic-(.+)\.deb$/.exec(name)?.[1];
            installed.set(vendor ?? (name.endsWith(".deb") ? "fromfile" : name), name);
        }
        if (args[0] === "remove") {
            for (const each of args.slice(2)) {
                installed.delete(each);
            }
        }
        const output = args.includes("--print-uris") ? `'http://deb/${name}.deb' ${name}.deb 4096 SHA256:x\n` : "";
        return { done: Promise.resolve({ code: 0, output }), stop: () => undefined };
    };
    const system: LinuxAppsSystem = {
        apt,
        command: () => ({ done: Promise.resolve({ code: 0, output: "https://maker.example/current.deb\n" }), stop: () => undefined }),
        download: async (url, dest, { onProgress }) => {
            calls.push(`download ${url} ${dest}`);
            onProgress(5, 10);
        },
        arch: "amd64",
        publish: () => {
            published += 1;
        },
        entries: async () => [...installed.keys()].map((name) => entry(name, installed.get(name) ?? name)),
        owners: async (files) => new Map(files.map((file) => [file, file.split("/").at(-1)?.replace(".desktop", "") ?? ""])),
        packages: async (names) => new Map(names.filter((name) => installed.has(name)).map((name) => [name, { version: "1.0", sizeBytes: 1000 }])),
        debField: async (file) => (file.endsWith(".deb") ? "fromfile" : undefined),
        sinceBirth: async () => new Set(),
        newer: async () => false,
        kept: keptInMemory(kept),
        processes: async () => [],
        resolveProgram: async (command) => command,
        listsRead: async () => false,
        gpu: () => false,
        drawing: async () => false,
        openOnDesktop: async (argv, options) => {
            opened.push({ argv, options });
            return { window: "0x01000007", group: 4242 };
        },
        openOnScreen: async (id) => {
            onScreen.push(id);
            return { group: undefined };
        },
        quit: { processes: async () => [], windows: async () => [], close: async () => undefined, signal: () => undefined },
        notOnScreen: () => undefined,
        openLog: async () => "it printed this",
        declarations: {
            declared: async () => new Set(declared),
            declare: async (name) => {
                declared.add(name);
                return undefined;
            },
            undeclare: async (name) => {
                declared.delete(name);
            },
        },
        hold: () => () => undefined,
        workspaceFile: async (path) => (path.startsWith("missing") ? undefined : `/work/${path}`),
        appImages: { apps: "/tmp/no-appimages", entries: "/tmp/no-appimages-entries" },
        onWindows: () => () => undefined,
        ...extra,
    };
    return { system, installed, declared, kept, calls, agents, start, opened, onScreen, published: () => published };
};

const refusal = async (work: Promise<unknown>): Promise<string> => {
    const error = await work.then(
        () => undefined,
        (failed: unknown) => failed,
    );
    return error instanceof AppRefusal ? `${error.kind}: ${error.message}` : `not refused: ${String(error)}`;
};

const installInput = (id: string) => ({ listing: id, place: "sandbox", source: "debian", build: "linux" as const });

const apps = (fake: ReturnType<typeof fakeSystem>): LinuxApps => createLinuxApps(fake.system, CATALOG);

describe("createLinuxApps", () => {
    test("a fit for each Debian package says what a run here showed, and a GPU app waits for a GPU", async () => {
        const state = await apps(fakeSystem()).state(SANDBOX);
        const fits = new Map(state.fits.map((fit) => [fit.listing, fit]));
        expect([...fits.keys()]).toEqual(["gimp", "vlc", "racer", "notes", "discord"]);
        expect(fits.get("gimp")).toMatchObject({ verdict: "works" });
        expect(fits.get("vlc")).toMatchObject({ verdict: "blocked" });
        expect(fits.get("racer")).toMatchObject({ verdict: "blocked", lift: { kind: "capability", what: "gpu" } });
        expect(fits.get("notes")).toMatchObject({ verdict: "untested" });
        const onGpu = await apps(fakeSystem({ gpu: () => true })).state(SANDBOX);
        expect(onGpu.fits.find((fit) => fit.listing === "racer")?.verdict).toBe("untested");
    });

    test("refuses an install it cannot do here", async () => {
        const source = apps(fakeSystem());
        expect(await refusal(source.install({ ...installInput("gimp"), place: "device:ada" }))).toStartWith("invalid:");
        expect(await refusal(source.install({ ...installInput("gimp"), build: "windows" }))).toStartWith("invalid:");
        expect(await refusal(source.install(installInput("nope")))).toStartWith("unknown:");
        expect(await refusal(source.install(installInput("chatty")))).toStartWith("invalid:");
        expect(await refusal(source.install(installInput("racer")))).toStartWith("refused:");
        expect(await refusal(source.install(installInput("vlc")))).toStartWith("refused:");
    });

    test("installs with apt, declares it so a rebuild keeps it, and answers the app it made", async () => {
        const fake = fakeSystem();
        const source = apps(fake);
        const job = await source.install(installInput("notes"));
        expect(job).toMatchObject({ op: "install", listing: "notes", phase: "queued", place: "sandbox", source: "debian" });
        expect((await source.install(installInput("notes"))).id).toBe(job.id);
        await source.idle();
        const done = (await source.state(SANDBOX)).jobs.find((each) => each.id === job.id);
        expect(done).toMatchObject({ phase: "done", key: "debian:notes" });
        expect(done?.detail).toBeUndefined();
        expect(fake.calls).toEqual([
            "update",
            "install -y -qq --no-install-recommends --print-uris notes",
            "install -y --no-install-recommends --download-only notes",
            "install -y --no-install-recommends notes",
        ]);
        expect([...fake.declared]).toEqual(["notes"]);
        const notes = (await source.state(SANDBOX)).installed.find((app) => app.key === "debian:notes");
        expect(notes).toMatchObject({ listing: "notes", name: "Notes", removable: true, version: "1.0" });
    });

    test("installs a maker's own package where Debian has none, and starts it as the catalog says", async () => {
        const fake = fakeSystem();
        const source = apps(fake);
        const job = await source.install(installInput("discord"));
        await source.idle();
        expect((await source.state(SANDBOX)).jobs.find((each) => each.id === job.id)).toMatchObject({ phase: "done", key: "debian:discord" });
        expect(fake.calls).toEqual([
            "download https://maker.example/current.deb /tmp/intentic-discord.deb",
            "update",
            "install -y -qq --no-install-recommends --print-uris /tmp/intentic-discord.deb",
            "install -y --no-install-recommends --download-only /tmp/intentic-discord.deb",
            "install -y --no-install-recommends /tmp/intentic-discord.deb",
        ]);
        expect([...fake.declared]).toEqual(["discord"]);
        await source.open({ key: "debian:discord" });
        expect(fake.opened[0]?.argv).toEqual(["/usr/bin/discord", "--small"]);
    });

    test("says a maker's package is not built for an ARM sandbox, and refuses it there", async () => {
        const source = apps(fakeSystem({ arch: "arm64" }));
        expect((await source.state(SANDBOX)).fits.find((fit) => fit.listing === "discord")).toMatchObject({ verdict: "blocked" });
        expect(await refusal(source.install(installInput("discord")))).toStartWith("refused:");
        expect((await source.install(installInput("notes"))).phase).toBe("queued");
        await source.idle();
    });

    test("only declares a package that is installed already, and says so when declaring fails", async () => {
        const fake = fakeSystem();
        fake.installed.set("notes", "Notes");
        const source = createLinuxApps({ ...fake.system, declarations: { ...fake.system.declarations, declare: async () => "a proposal for notes is waiting" } }, CATALOG);
        const job = await source.install(installInput("notes"));
        await source.idle();
        expect(fake.calls).toEqual([]);
        expect((await source.state(SANDBOX)).jobs.find((each) => each.id === job.id)?.detail).toBe(
            "Installed, but a rebuild will not bring it back: a proposal for notes is waiting",
        );
    });

    test("keeps a .deb from the workspace rather than declaring it, until the app is removed, and refuses other files", async () => {
        const fake = fakeSystem();
        const source = apps(fake);
        const job = await source.installFile({ place: "sandbox", path: "uploads/thing.deb" });
        await source.idle();
        expect(fake.calls.at(-1)).toBe("install -y --no-install-recommends /work/uploads/thing.deb");
        expect(fake.declared.size).toBe(0);
        expect((await source.state(SANDBOX)).jobs.find((each) => each.id === job.id)).toMatchObject({
            phase: "done",
            detail: "Kept with this sandbox: an update brings it back",
        });
        expect(fake.kept.get("fromfile")).toMatchObject({ key: "debian:fromfile", how: { kind: "deb", package: "fromfile", version: "1.0" } });
        expect((await source.state(SANDBOX)).installed.find((app) => app.key === "debian:fromfile")).toMatchObject({ removable: true });
        await source.remove({ key: "debian:fromfile" });
        await source.idle();
        expect(fake.kept.size).toBe(0);
        expect(fake.installed.has("fromfile")).toBe(false);
        expect(await refusal(source.installFile({ place: "sandbox", path: "missing.deb" }))).toBe("unknown: There is no file at missing.deb in the workspace.");
        expect(await refusal(source.installFile({ place: "sandbox", path: "notes.txt" }))).toStartWith("invalid:");
    });

    test("a .deb of a package its maker or Debian has is declared by its name, and kept only when that fails", async () => {
        const fake = fakeSystem({ debField: async (file) => file.split("/").at(-1)?.replace(".deb", "") });
        const source = apps(fake);
        for (const name of ["discord", "notes"]) {
            fake.installed.set(name, name);
            await source.installFile({ place: "sandbox", path: `uploads/${name}.deb` });
        }
        await source.idle();
        expect(fake.calls.filter((call) => call.startsWith("download"))).toEqual([]);
        expect([...fake.declared]).toEqual(["discord", "notes"]);
        expect(fake.kept.size).toBe(0);

        const refusing = createLinuxApps({ ...fake.system, declarations: { ...fake.system.declarations, declare: async () => "steps for it wait already" } }, CATALOG);
        await refusing.installFile({ place: "sandbox", path: "uploads/discord.deb" });
        await refusing.idle();
        expect([...fake.kept.keys()]).toEqual(["discord"]);
    });

    test("opens on the desktop, answering its window, or on the owner's screen when asked or while it draws there", async () => {
        const fake = fakeSystem();
        fake.installed.set("notes", "Notes");
        const source = apps(fake);
        expect(await source.open({ key: "debian:notes" })).toEqual({ opens: "browsers", window: "0x01000007" });
        expect(fake.opened[0]?.argv).toEqual(["/usr/bin/notes"]);
        expect(await source.open({ key: "debian:notes", where: "screen" })).toEqual({ opens: "screen" });
        expect(fake.onScreen).toEqual(["notes"]);
        const drawing = createLinuxApps({ ...fake.system, drawing: async () => true }, CATALOG);
        expect(await drawing.open({ key: "debian:notes" })).toEqual({ opens: "screen" });
        expect(await refusal(source.open({ key: "debian:gone" }))).toStartWith("unknown:");
    });

    test("falls back to the desktop for an app that will not start on the owner's screen, and remembers it", async () => {
        const tried: string[] = [];
        const said: string[] = [];
        const fake = fakeSystem({
            drawing: async () => true,
            notOnScreen: (key, reason) => said.push(`${key}: ${reason}`),
            openOnScreen: async (id) => {
                tried.push(id);
                throw new AppRefusal("failed", "Notes ended as it started: cannot open display");
            },
        });
        fake.installed.set("notes", "Notes");
        const source = apps(fake);
        const notes = async () => (await source.state(SANDBOX)).installed.find((app) => app.key === "debian:notes");
        expect(await notes()).toMatchObject({ opens: "screen", stoppable: true });
        expect(await source.open({ key: "debian:notes" })).toEqual({ opens: "browsers", window: "0x01000007" });
        expect(await notes()).toMatchObject({ opens: "browsers" });
        expect(said).toEqual(["debian:notes: Notes ended as it started: cannot open display"]);
        expect((await notes())?.problem).toBeUndefined();
        await source.open({ key: "debian:notes" });
        expect(tried).toEqual(["notes"]);
        // Asked for that screen by name, the refusal is the answer.
        expect(await refusal(source.open({ key: "debian:notes", where: "screen" }))).toStartWith("failed:");
    });

    test("an app is opened with one of its commands where it opens, and one that fails is nothing wrong with the app", async () => {
        const COMPOSE = "[Desktop Entry]\nActions=compose;\n[Desktop Action compose]\nName=New note\nExec=/usr/bin/notes --compose\n";
        const asked: (readonly string[])[] = [];
        let refuses = false;
        let drawing = false;
        const fake = fakeSystem({
            entries: async () => [{ ...entry("notes", "Notes"), text: COMPOSE }],
            drawing: async () => drawing,
            openOnScreen: async (_id, { command = (argv) => argv }) => {
                if (refuses) {
                    throw new AppRefusal("failed", "Notes ended as it started: no such option");
                }
                asked.push(command(["/usr/bin/notes"]));
                return { group: undefined };
            },
        });
        const source = apps(fake);
        const notes = async () => (await source.state(SANDBOX)).installed[0];
        expect((await notes())?.commands).toEqual([{ id: "compose", label: "New note" }]);
        expect(await source.open({ key: "debian:notes", command: "compose" })).toEqual({ opens: "browsers", window: "0x01000007" });
        expect([fake.opened[0]?.argv, fake.opened[0]?.options.isCommand]).toEqual([["/usr/bin/notes", "--compose"], true]);
        expect(await refusal(source.open({ key: "debian:notes", command: "gone" }))).toStartWith("unknown:");

        drawing = true;
        const onScreen = createLinuxApps(fake.system, CATALOG);
        expect(await onScreen.open({ key: "debian:notes", command: "compose" })).toEqual({ opens: "screen" });
        expect(asked).toEqual([["/usr/bin/notes", "--compose"]]);
        refuses = true;
        expect(await refusal(onScreen.open({ key: "debian:notes", command: "compose" }))).toStartWith("failed:");
        const after = (await onScreen.state(SANDBOX)).installed[0];
        expect([after?.opens, after?.problem, fake.opened.length]).toEqual(["screen", undefined, 1]);
    });

    test("an app open on the sandbox desktop and asked for on the screen is quit there first, and stays when it asks something", async () => {
        const table: ProcessInfo[] = [{ pid: 80, parent: 1, group: 80, exe: "/usr/bin/notes", argv: ["/usr/bin/notes"] }];
        const windows = [{ id: "0x01000007", pid: 80, over: false }];
        const events: string[] = [];
        let asks = true;
        const fake = fakeSystem({
            drawing: async () => true,
            processes: async () => [...table],
            openOnScreen: async (id) => {
                events.push(`starts ${id}`);
                return { group: undefined };
            },
            quit: {
                processes: async () => [...table],
                windows: async () => [...windows],
                close: async (id) => {
                    events.push(`closes ${id}`);
                    if (asks) {
                        windows.push({ id: "0x01000009", pid: 80, over: true });
                    } else {
                        windows.length = 0;
                        table.length = 0;
                    }
                },
                signal: () => undefined,
            },
        });
        fake.installed.set("notes", "Notes");
        const source = apps(fake);
        expect(await refusal(source.open({ key: "debian:notes", where: "screen" }))).toStartWith("refused: Notes is open in a tab");
        expect(events).toEqual(["closes 0x01000007"]);
        asks = false;
        windows.length = 1;
        expect(await source.open({ key: "debian:notes", where: "screen" })).toEqual({ opens: "screen" });
        expect(events.slice(1)).toEqual(["closes 0x01000007", "starts notes"]);
    });

    test("quits an app by its own processes, with what they started", async () => {
        const table: ProcessInfo[] = [
            { pid: 80, parent: 1, group: 80, exe: "/usr/bin/notes", argv: ["/usr/bin/notes"] },
            { pid: 81, parent: 80, group: 80, exe: "/usr/lib/helper", argv: ["helper"] },
            { pid: 90, parent: 1, group: 90, exe: "/usr/bin/gimp", argv: ["gimp"] },
        ];
        const fake = fakeSystem();
        const ended: number[] = [];
        const quit = {
            processes: async () => table,
            windows: async () => [],
            close: async () => undefined,
            signal: (pid: number) => {
                ended.push(pid);
                table.splice(table.findIndex((each) => each.pid === pid), 1);
            },
        };
        fake.installed.set("notes", "Notes");
        const source = createLinuxApps({ ...fake.system, processes: async () => table, quit }, CATALOG);
        expect(await source.stop({ key: "debian:notes" })).toEqual({ running: true });
        expect(await source.stop({ key: "debian:notes", force: true })).toEqual({ running: false });
        expect(ended).toEqual([80, 81]);
        expect(await refusal(source.stop({ key: "debian:gone" }))).toStartWith("unknown:");
    });

    test("keeps a failed open as the app's problem, and hands it to an agent with what it printed", async () => {
        const fake = fakeSystem({
            openOnDesktop: async () => {
                throw new AppRefusal("failed", "Notes ended as it started: cannot open display");
            },
        });
        fake.installed.set("notes", "Notes");
        const source = apps(fake);
        expect(await refusal(source.fix({ key: "debian:notes" }, fake.start))).toBe("refused: Notes opened the last time it was asked to.");
        expect(await refusal(source.open({ key: "debian:notes" }))).toStartWith("failed:");
        const notes = (await source.state(SANDBOX)).installed.find((app) => app.key === "debian:notes");
        expect(notes?.problem).toBe("Notes ended as it started: cannot open display");
        expect(await source.fix({ key: "debian:notes" }, fake.start)).toEqual({ conversation: "conv-fix" });
        expect(fake.agents[0]?.brief).toContain("cannot open display");
        expect(fake.agents[0]?.brief).toContain("it printed this");
    });

    test("removes what it may, taking the declaration out, and refuses the image's own apps", async () => {
        const fake = fakeSystem();
        const source = apps(fake);
        await source.install(installInput("notes"));
        await source.idle();
        expect(await refusal(source.remove({ key: "debian:xterm" }))).toBe("refused: XTerm came with this sandbox's image: it is not removed from here.");
        const removal = await source.remove({ key: "debian:notes" });
        expect(await refusal(source.cancel({ id: removal.id, source: "debian" }))).toStartWith("refused:");
        await source.idle();
        expect(fake.installed.has("notes")).toBe(false);
        expect(fake.declared.size).toBe(0);
        expect(fake.calls).toContain("remove -y notes");
        expect((await source.state(SANDBOX)).installed.map((app) => app.key)).toEqual(["debian:xterm"]);
    });

    test("installs a package by its name, in the catalog or not, and declares it for the next rebuild", async () => {
        const fake = fakeSystem();
        const source = apps(fake);
        const listed = await source.follow(source.installNamed("notes", "Some notes").id, () => undefined);
        expect(listed).toMatchObject({ phase: "done", key: "debian:notes", listing: "notes", name: "Notes" });
        const other = await source.follow(source.installNamed("pidgin", "Pidgin").id, () => undefined);
        expect(other).toMatchObject({ phase: "done", key: "debian:pidgin", name: "Pidgin" });
        expect([...fake.declared].toSorted()).toEqual(["notes", "pidgin"]);
        expect(await source.follow(source.installNamed("discord", "discord").id, () => undefined)).toMatchObject({ listing: "discord", name: "Discord" });
        expect(() => apps(fakeSystem({ arch: "arm64" })).installNamed("discord", "Discord")).toThrow("built for Intel and AMD processors only");
    });

    const debianYaml = `---
Type: desktop-application
ID: xterm.desktop
Package: xterm
Name:
  C: XTerm
Summary:
  C: Terminal emulator
Categories:
- System
Launchable:
  desktop-id:
  - xterm.desktop
---
Type: desktop-application
ID: org.gnome.gitg
Package: gitg
Name:
  C: gitg
Summary:
  C: A GUI for git
Categories:
- Development
Launchable:
  desktop-id:
  - org.gnome.gitg.desktop
`;

    test("state lists an installed Debian app and not the rest of the archive, without searching", async () => {
        const { index } = parseDep11(debianYaml, []);
        let searches = 0;
        const archive: ArchiveLookup = {
            resident: () => index.catalog,
            search: async () => {
                searches += 1;
                return { hits: [] };
            },
            resolve: async (id) => index.catalog.find((app) => app.id === id),
        };
        const state = await createLinuxApps(fakeSystem().system, CATALOG, archive).state(SANDBOX);
        expect(searches).toBe(0);
        const ids = state.listings.map((listing) => listing.id);
        expect(ids).toContain("xterm");
        expect(ids).not.toContain("org.gnome.gitg");
        expect(state.fits.find((fit) => fit.listing === "xterm")).toMatchObject({ verdict: "untested", how: "Debian package", archive: { version: "1.0" } });
        expect(state.fits.find((fit) => fit.listing === "xterm")?.checked).toBeUndefined();
    });

    test("installs a Debian app the catalog does not list, through apt", async () => {
        const { index } = parseDep11(debianYaml, []);
        const archive: ArchiveLookup = {
            resident: () => [],
            search: async () => ({ hits: [] }),
            resolve: async (id) => index.catalog.find((app) => app.id === id),
        };
        const fake = fakeSystem();
        const source = createLinuxApps(fake.system, CATALOG, archive);
        const job = await source.install(installInput("org.gnome.gitg"));
        await source.idle();
        expect((await source.state(SANDBOX)).jobs.find((each) => each.id === job.id)).toMatchObject({ phase: "done", key: "debian:gitg" });
        expect(fake.calls).toContain("install -y --no-install-recommends gitg");
        expect([...fake.declared]).toContain("gitg");
    });
});
