import type { ExtensionProblem } from "@intentic/sandbox-contract/protocol/raw/extension-problems";
import type { AppPlaceInfo } from "@intentic/sandbox-contract/schemas/native-apps";
import { AppRefusal, type FixStarter } from "../source.js";
import type { AptRunner } from "./apt.js";
import type { CatalogApp } from "./linux-catalog.js";
import type { ReadApp } from "./installed.js";
import { createLinuxApps, type LinuxApps } from "./linux-apps.js";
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

// gimp and vlc carry the run's checks (checked.ts); the rest are this test's own.
const CATALOG: readonly CatalogApp[] = [
    listing("gimp", "GIMP", "gimp"),
    listing("vlc", "VLC media player", "vlc"),
    listing("racer", "Racer", "racer", { desktop: ["racer"], gpu: true }),
    listing("notes", "Notes", "notes"),
    listing("chatty", "Chatty", undefined),
];

const entry = (id: string, name: string): ReadApp => ({
    entry: { id, name, note: null, icon: null, argv: [`/usr/bin/${id}`] },
    file: `/usr/share/applications/${id}.desktop`,
    text: "[Desktop Entry]\n",
    icon: null,
});

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// A sandbox in memory: dpkg's packages, the entries they put down, and every apt call made.
const fakeSystem = (extra: Partial<LinuxAppsSystem> = {}) => {
    const installed = new Map<string, string>([["xterm", "XTerm"]]);
    const declared = new Set<string>();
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
            installed.set(name.endsWith(".deb") ? "fromfile" : name, name);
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
        command: () => ({ done: Promise.resolve({ code: 0, output: "" }), stop: () => undefined }),
        publish: () => {
            published += 1;
        },
        entries: async () => [...installed.keys()].map((name) => entry(name, installed.get(name) ?? name)),
        owners: async (files) => new Map(files.map((file) => [file, file.split("/").at(-1)?.replace(".desktop", "") ?? ""])),
        packages: async (names) => new Map(names.filter((name) => installed.has(name)).map((name) => [name, { version: "1.0", sizeBytes: 1000 }])),
        debField: async (file) => (file.endsWith(".deb") ? "fromfile" : undefined),
        sinceBirth: async () => new Set(),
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
    return { system, installed, declared, calls, agents, start, opened, onScreen, published: () => published };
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
    test("lists the catalog, and a fit for each Debian package with what a run here showed", async () => {
        const state = await apps(fakeSystem()).state(SANDBOX);
        expect(state.listings.map((each) => each.id)).toEqual(["gimp", "vlc", "racer", "notes", "chatty"]);
        expect(state.listings[0]).not.toHaveProperty("sandbox");
        const fits = new Map(state.fits.map((fit) => [fit.listing, fit]));
        expect([...fits.keys()]).toEqual(["gimp", "vlc", "racer", "notes"]);
        expect(fits.get("gimp")).toMatchObject({ verdict: "works", how: "Debian package", build: "linux", checked: { on: "Debian trixie" } });
        expect(fits.get("gimp")?.shots).toHaveLength(1);
        expect(fits.get("vlc")).toMatchObject({ verdict: "blocked" });
        expect(fits.get("vlc")?.lift).toBeUndefined();
        expect(fits.get("racer")).toMatchObject({ verdict: "blocked", lift: { kind: "capability", what: "gpu" } });
        expect(fits.get("notes")).toMatchObject({ verdict: "untested", facts: [], shots: [] });
        expect(fits.get("notes")?.checked).toBeUndefined();
    });

    test("leaves the GPU block off when this sandbox has a GPU, and says nothing of a place it is not", async () => {
        const fake = fakeSystem({ gpu: () => true });
        const state = await apps(fake).state(SANDBOX);
        expect(state.fits.find((fit) => fit.listing === "racer")?.verdict).toBe("untested");
        const elsewhere = await apps(fake).state([]);
        expect(elsewhere.fits).toEqual([]);
        expect(elsewhere.installed).toEqual([]);
    });

    test("counts each package's download in the background once the package lists are here", async () => {
        const fake = fakeSystem({ listsRead: async () => true });
        const source = apps(fake);
        await source.state(SANDBOX);
        await settle();
        const fits = (await source.state(SANDBOX)).fits;
        expect(fits.find((fit) => fit.listing === "notes")?.downloadBytes).toBe(4096);
    });

    test("refuses an install it cannot do here, in the owner's words", async () => {
        const source = apps(fakeSystem());
        expect(await refusal(source.install({ ...installInput("gimp"), place: "device:ada" }))).toStartWith("invalid:");
        expect(await refusal(source.install({ ...installInput("gimp"), build: "windows" }))).toStartWith("invalid:");
        expect(await refusal(source.install(installInput("nope")))).toBe('unknown: The Linux catalog has no app called "nope".');
        expect(await refusal(source.install(installInput("chatty")))).toBe("invalid: Chatty has no Debian package to install in this sandbox.");
        expect(await refusal(source.install(installInput("racer")))).toStartWith("refused: Needs a GPU");
        expect(await refusal(source.install(installInput("vlc")))).toStartWith("refused: VLC refuses to run as root");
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

    test("installs a .deb from the workspace without declaring it, and refuses other files", async () => {
        const fake = fakeSystem();
        const source = apps(fake);
        const job = await source.installFile({ place: "sandbox", path: "uploads/thing.deb" });
        await source.idle();
        expect(fake.calls.at(-1)).toBe("install -y --no-install-recommends /work/uploads/thing.deb");
        expect(fake.declared.size).toBe(0);
        expect((await source.state(SANDBOX)).jobs.find((each) => each.id === job.id)).toMatchObject({
            phase: "done",
            detail: "Installed from a file: a rebuild of this sandbox leaves it out",
        });
        expect(await refusal(source.installFile({ place: "sandbox", path: "missing.deb" }))).toBe("unknown: There is no file at missing.deb in the workspace.");
        expect(await refusal(source.installFile({ place: "sandbox", path: "notes.txt" }))).toStartWith("invalid:");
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
        const fake = fakeSystem({
            drawing: async () => true,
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
        expect((await notes())?.problem).toBeUndefined();
        await source.open({ key: "debian:notes" });
        expect(tried).toEqual(["notes"]);
        // Asked for that screen by name, the refusal is the answer.
        expect(await refusal(source.open({ key: "debian:notes", where: "screen" }))).toStartWith("failed:");
    });

    test("shows an app on the owner's screen running until it ends, and one that ends at once as one for the desktop", async () => {
        let end: ((group: number, failed: boolean) => void) | undefined;
        const table: ProcessInfo[] = [];
        const fake = fakeSystem({
            drawing: async () => true,
            processes: async () => table,
            openOnScreen: async (_, { exited }) => {
                end = exited;
                table.push({ pid: 71, parent: 1, group: 70, exe: "/usr/lib/notes/app", argv: ["app"] });
                return { group: 70 };
            },
        });
        fake.installed.set("notes", "Notes");
        const source = apps(fake);
        const notes = async () => (await source.state(SANDBOX)).installed.find((app) => app.key === "debian:notes");
        await source.open({ key: "debian:notes" });
        expect(await notes()).toMatchObject({ running: true, opens: "screen" });
        table.length = 0;
        end?.(70, false);
        expect(await notes()).toMatchObject({ running: false, opens: "screen" });
        await source.open({ key: "debian:notes" });
        table.length = 0;
        end?.(70, true);
        expect(await notes()).toMatchObject({ running: false, opens: "browsers", problem: expect.stringContaining("It closed as it opened in its own window.") });
    });

    test("brings up an app that runs on the desktop there, though the sandbox draws on the owner's screen too", async () => {
        const table: ProcessInfo[] = [{ pid: 80, parent: 1, group: 80, exe: "/usr/bin/notes", argv: ["/usr/bin/notes"] }];
        const fake = fakeSystem({ drawing: async () => true, processes: async () => table });
        const source = createLinuxApps({ ...fake.system, quit: { ...fake.system.quit, windows: async () => [{ id: "0x7", pid: 80, over: false }] } }, CATALOG);
        fake.installed.set("notes", "Notes");
        expect(await source.open({ key: "debian:notes" })).toMatchObject({ opens: "browsers" });
        expect(fake.onScreen).toEqual([]);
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
        expect(fake.agents[0]?.title).toBe("Fix Notes");
        expect(fake.agents[0]?.brief).toContain("cannot open display");
        expect(fake.agents[0]?.brief).toContain("it printed this");
        expect(fake.agents[0]?.brief).toContain("Debian package notes");
    });

    test("hands a failed install to an agent with its log, and refuses one that did not fail", async () => {
        const failing: AptRunner = (args) => ({
            done: Promise.resolve(args[0] === "update" ? { code: 0, output: "" } : { code: 100, output: "E: Unable to locate package notes" }),
            stop: () => undefined,
        });
        const fake = fakeSystem({ apt: failing });
        const source = apps(fake);
        const job = await source.install(installInput("notes"));
        await source.idle();
        const failed = (await source.state(SANDBOX)).jobs.find((each) => each.id === job.id);
        expect(failed).toMatchObject({ phase: "failed", fixable: true });
        expect(await source.fix({ job: { id: job.id, source: "debian" } }, fake.start)).toEqual({ conversation: "conv-fix" });
        expect(fake.agents[0]?.brief).toContain("E: Unable to locate package notes");
        expect(fake.agents[0]?.brief).toContain("`environment install notes`");
        expect(fake.agents[0]?.title).toBe("Fix the Notes install");
        expect(await refusal(source.fix({ job: { id: "apt-nope", source: "debian" } }, fake.start))).toStartWith("unknown:");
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
});
