import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import type { AptRunner, CommandRunner } from "./apt.js";
import { createKeptInstalls } from "./kept-installs.js";
import { createLinuxApps, type LinuxApps } from "./linux-apps.js";
import type { LinuxAppsSystem } from "./linux-system.js";

// A history volume and the containers that come and go over it, as folders: apt is a list in memory, a .deb is a text
// naming its version, and an AppImage is a script that unpacks itself.

const HERE = [{ place: SANDBOX_PLACE, label: "This sandbox", os: "linux", online: true }] as const;

let dir: string;
let history: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "kept-apps-"));
    history = join(dir, "history");
    await Promise.all([mkdir(history), mkdir(join(dir, "work"))]);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const run: CommandRunner = (command, args, cwd) => ({
    done: new Promise((resolve) => {
        execFile(command, [...args], { cwd }, (error, stdout, stderr) => resolve({ code: error === null ? 0 : 1, output: `${stdout}${stderr}` }));
    }),
    stop: () => undefined,
});

interface Container {
    readonly apps: LinuxApps;
    readonly root: string;
    // Package to version, as its dpkg has them.
    readonly packages: Map<string, string>;
    readonly network: { up: boolean };
    readonly installs: string[];
}

// The next container: what the last one held outside the volume is gone, and its paths are the same.
const container = async (image: Readonly<Record<string, string>> = {}): Promise<Container> => {
    const root = join(dir, "container");
    await rm(root, { recursive: true, force: true });
    const [entries, opt] = [join(root, "entries"), join(root, "opt")];
    await Promise.all([mkdir(entries, { recursive: true }), mkdir(opt, { recursive: true })]);
    const packages = new Map<string, string>();
    const network = { up: true };
    const installs: string[] = [];
    const put = async (name: string, version: string): Promise<void> => {
        packages.set(name, version);
        await writeFile(join(entries, `${name}.desktop`), "[Desktop Entry]\n");
    };
    for (const [name, version] of Object.entries(image)) {
        await put(name, version);
    }
    const apt: AptRunner = (args) => ({
        stop: () => undefined,
        done: (async () => {
            if (args[0] === "update" && !network.up) {
                return { code: 100, output: "E: Temporary failure resolving 'deb.debian.org'" };
            }
            if (args[0] === "install" && !args.includes("--print-uris") && !args.includes("--download-only")) {
                const [name = "", version = ""] = (await readFile(args.at(-1) ?? "", "utf8")).split(" ");
                installs.push(name);
                await put(name, version);
            }
            if (args[0] === "remove") {
                for (const name of args.slice(2)) {
                    packages.delete(name);
                    await rm(join(entries, `${name}.desktop`), { force: true });
                }
            }
            return { code: 0, output: "" };
        })(),
    });
    const system: LinuxAppsSystem = {
        apt,
        command: run,
        download: async () => undefined,
        arch: "amd64",
        publish: () => undefined,
        entries: async () =>
            await Promise.all(
                (await readdir(entries)).map(async (file) => {
                    const id = file.replace(".desktop", "");
                    return {
                        entry: { id, name: id, note: null, icon: null, argv: [`/usr/bin/${id}`] },
                        file: join(entries, file),
                        text: await readFile(join(entries, file), "utf8"),
                        icon: null,
                    };
                }),
            ),
        owners: async (files) =>
            new Map(
                files.flatMap((file) =>
                    [...packages.keys()].filter((name) => file.endsWith(`/${name}.desktop`)).map((name) => [file, name] as const),
                ),
            ),
        packages: async (names) =>
            new Map(names.flatMap((name) => (packages.has(name) ? [[name, { version: packages.get(name) ?? "", sizeBytes: 1 }] as const] : []))),
        debField: async (file) => (await readFile(file, "utf8")).split(" ")[0],
        newer: async (one, other) => Number(one) > Number(other),
        kept: createKeptInstalls(history, join(root, "placed")),
        sinceBirth: async () => new Set(),
        processes: async () => [],
        resolveProgram: async (command) => command,
        listsRead: async () => true,
        gpu: () => false,
        drawing: async () => false,
        openOnDesktop: async () => ({ window: undefined, group: 1 }),
        openOnScreen: async () => ({ group: undefined }),
        quit: { processes: async () => [], windows: async () => [], close: async () => undefined, signal: () => undefined },
        notOnScreen: () => undefined,
        openLog: async () => "",
        declarations: { declared: async () => new Set(), declare: async () => undefined, undeclare: async () => undefined },
        hold: () => () => undefined,
        workspaceFile: async (path) => join(dir, "work", path),
        appImages: { apps: opt, entries },
        onWindows: () => () => undefined,
    };
    return { apps: createLinuxApps(system, []), root, packages, network, installs };
};

const restored = async ({ apps }: Container, wait: (ms: number) => Promise<void> = async () => undefined): Promise<readonly string[]> => {
    const said: string[] = [];
    await apps.restore({ say: (problem) => said.push(problem), wait });
    return said;
};
const deb = async ({ apps }: Container, version: string): Promise<void> => {
    await writeFile(join(dir, "work/tool.deb"), `tool ${version}`);
    const job = await apps.installFile({ place: SANDBOX_PLACE, path: "tool.deb" });
    expect(await apps.follow(job.id, () => undefined)).toMatchObject({ phase: "done", detail: "Kept with this sandbox: an update brings it back" });
};
const keptFiles = async (): Promise<string[]> => (await readdir(join(history, "app-installs"))).toSorted();

test("a .deb, an AppImage and a folder with its entry are there again in the next container, and shown as coming until then", async () => {
    const first = await container();
    await deb(first, "2");
    await writeFile(
        join(dir, "work/Paint.AppImage"),
        `#!/bin/sh\nmkdir squashfs-root && cd squashfs-root && echo run >AppRun && printf '[Desktop Entry]\\nType=Application\\nName=Paint\\nExec=paint\\n' >paint.desktop\n`,
    );
    const image = await first.apps.installFile({ place: SANDBOX_PLACE, path: "Paint.AppImage" });
    expect(await first.apps.follow(image.id, () => undefined)).toMatchObject({ phase: "done", key: "debian:intentic-appimage-paint" });
    await mkdir(join(dir, "arrived"));
    await writeFile(join(dir, "arrived/draw"), "the program", { mode: 0o755 });
    const place = {
        folder: join(first.root, "opt/Draw"),
        entry: { file: join(first.root, "entries/draw.desktop"), text: "[Desktop Entry]\nName=Draw\n" },
    };
    const folder = first.apps.installUnpacked({ name: "Draw", from: join(dir, "arrived"), ...place });
    expect(await first.apps.follow(folder.id, () => undefined)).toMatchObject({ phase: "done" });
    expect(await keptFiles()).toEqual(["draw.tar.zst", "installs.json", "intentic-appimage-paint.AppImage", "tool.deb"]);

    const next = await container();
    expect(await restored(next)).toEqual([]);
    const { jobs } = await next.apps.state(HERE);
    expect(jobs.map(({ op, name, key }) => ({ op, name, key }))).toEqual([
        { op: "install", name: "tool", key: "debian:tool" },
        { op: "install", name: "intentic-appimage-paint", key: "debian:intentic-appimage-paint" },
        { op: "install", name: "Draw", key: "debian:draw" },
    ]);
    expect(next.packages.get("tool")).toBe("2");
    expect(await readFile(join(next.root, "opt/paint/AppRun"), "utf8")).toBe("run\n");
    expect(await readFile(join(place.folder, "draw"), "utf8")).toBe("the program");
    expect(await readFile(place.entry.file, "utf8")).toBe(place.entry.text);

    // Started again in the same container, there is nothing left to do.
    await restored(next);
    expect(next.installs).toEqual(["tool"]);
});

test("what was removed stays away, from the Apps view or by hand", async () => {
    const first = await container();
    await deb(first, "2");
    await first.apps.remove({ key: "debian:tool" });
    await first.apps.idle();
    expect(await keptFiles()).toEqual(["installs.json"]);

    await deb(first, "2");
    first.packages.delete("tool");
    await rm(join(first.root, "entries/tool.desktop"));
    await restored(first);
    expect(await keptFiles()).toEqual(["installs.json"]);
    const next = await container();
    await restored(next);
    expect(next.installs).toEqual([]);
});

test("a package dpkg lost sight of is set right, and one the image has by itself, as new, needs its file no more", async () => {
    const first = await container();
    await deb(first, "2");
    // An update applied to the running sandbox by an older device: the files are there, dpkg's list is another.
    first.packages.delete("tool");
    await restored(first);
    expect(first.packages.get("tool")).toBe("2");

    const older = await container({ tool: "1" });
    await restored(older);
    expect(older.packages.get("tool")).toBe("2");
    const same = await container({ tool: "2" });
    await restored(same);
    expect(same.installs).toEqual([]);
    expect(await keptFiles()).toEqual(["installs.json"]);
});

test("without a network it is tried again, and only so often", async () => {
    await deb(await container(), "2");
    const next = await container();
    next.network.up = false;
    const waits: number[] = [];
    const said = await restored(next, async (ms) => {
        waits.push(ms);
        next.network.up = waits.length === 2;
    });
    expect(next.packages.get("tool")).toBe("2");
    expect(waits).toHaveLength(2);
    expect(said).toHaveLength(2);

    const never = await container();
    never.network.up = false;
    expect(await restored(never)).toHaveLength(4);
    // One line in the dock for the app, not one for each try.
    expect((await never.apps.state(HERE)).jobs).toHaveLength(1);
    expect(await keptFiles()).toContain("tool.deb");
});

test("a newer file of the same app takes the older one's place", async () => {
    const first = await container();
    await deb(first, "2");
    await deb(first, "3");
    expect(await readFile(join(history, "app-installs/tool.deb"), "utf8")).toBe("tool 3");
    const next = await container();
    await restored(next);
    expect(next.packages.get("tool")).toBe("3");
});
