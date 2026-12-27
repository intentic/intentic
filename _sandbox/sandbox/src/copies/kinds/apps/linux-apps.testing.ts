import { cp, readFile, rm, writeFile } from "node:fs/promises";
import type { AptRunner } from "../../../native-apps/debian/apt.js";
import { createKeptInstalls } from "../../../native-apps/debian/kept-installs.js";
import { createLinuxApps, type LinuxApps } from "../../../native-apps/debian/linux-apps.js";
import type { LinuxAppsSystem } from "../../../native-apps/debian/linux-system.js";
import { debianArchitecture } from "../../../native-apps/debian/repack.js";
import type { ProcessInfo } from "../../../native-apps/debian/system.js";
import { endAt, MARKS, type TestEnd } from "../app-kind.testing.js";
import { appKind, packingRoom } from "../app-kind.js";
import { keptAs } from "../kept.js";
import type { CopyKind } from "../../kind.js";
import { type AppSteps, linuxApps, LinuxBeforeSchema } from "./linux-apps.js";
import { join } from "node:path";

// A sandbox's Linux apps without apt, dpkg or a display: the Apps view's own source over a system in memory, where a .deb
// is a small JSON file saying what it installs, and a maker always publishes version 3 of its app.

export interface TestApp {
    readonly package: string;
    readonly name: string;
    readonly version?: string;
    // Put there by hand: no package has it, and nothing says where it came from.
    readonly byHand?: true;
}

export interface TestSandbox {
    readonly end: TestEnd;
    readonly kind: CopyKind;
    readonly linux: LinuxApps;
    readonly installed: Map<string, TestApp>;
    // What the environment installs by name, and the steps somebody wrote.
    readonly declared: Set<string>;
    readonly steps: Map<string, string>;
    // Every apt call, in order.
    readonly calls: string[];
    // Packages whose app runs now, and those that do not close when asked.
    readonly running: Set<string>;
    readonly stubborn: Set<string>;
    // Real processes of the test's own, which only the process table knows of.
    readonly programs: Set<number>;
    // The sandbox is updated: another container, with what its environment installs by name and nothing else.
    readonly updated: () => Promise<void>;
    // Whether a build that goes in live here drops what was installed meanwhile.
    readonly old: { device: boolean };
}

export const sandboxWith = async (...apps: readonly TestApp[]): Promise<TestSandbox> => {
    const end = await endAt();
    const installed = new Map(apps.map((app) => [app.package, app]));
    const [declared, steps, calls] = [new Set<string>(), new Map<string, string>(), [] as string[]];
    const [running, stubborn, programs] = [new Set<string>(), new Set<string>(), new Set<number>()];
    const entryOf = (name: string): Promise<void> => writeFile(join(end.home, `${name}.desktop`), "[Desktop Entry]\n");
    await Promise.all(apps.map(({ package: name }) => entryOf(name)));
    const gone = async (name: string): Promise<void> => {
        installed.delete(name);
        await rm(join(end.home, `${name}.desktop`), { force: true });
    };
    const placedHere = join(end.home, "placed");
    const old = { device: false };

    const apt: AptRunner = (args) => {
        const run = async (): Promise<{ code: number; output: string }> => {
            const target = args.at(-1) ?? "";
            calls.push(
                args
                    .filter((arg) => !arg.startsWith("-"))
                    .map((arg) => (arg.includes("/") ? "file.deb" : arg))
                    .join(" "),
            );
            if (target.startsWith("missing")) {
                return { code: 100, output: `E: Unable to locate package ${target}` };
            }
            if (args[0] === "install" && !args.includes("--print-uris") && !args.includes("--download-only")) {
                const app = target.endsWith(".deb") ? (JSON.parse(await readFile(target, "utf8")) as TestApp) : { package: target, name: target };
                installed.set(app.package, app);
                await entryOf(app.package);
            }
            if (args[0] === "remove") {
                await Promise.all(args.slice(2).map(gone));
            }
            return { code: 0, output: "" };
        };
        return { done: run(), stop: () => undefined };
    };
    const processes = async (): Promise<ProcessInfo[]> => [
        ...[...running].map((name, at) => ({
            pid: 10_000_000 + at,
            parent: 1,
            group: 10_000_000 + at,
            exe: `/usr/bin/${name}`,
            argv: [`/usr/bin/${name}`],
        })),
        ...[...programs].map((pid) => ({ pid, parent: 1, group: pid, exe: "/elsewhere", argv: [] })),
    ];
    const system: LinuxAppsSystem = {
        apt,
        // What it is asked to copy is really copied; nothing else runs.
        command: (command, args) => ({
            done: (command === "cp" ? cp(args.at(-2) ?? "", args.at(-1) ?? "", { recursive: true }) : Promise.resolve()).then(() => ({
                code: 0,
                output: command === "sh" ? "https://maker.example/current.deb" : "",
            })),
            stop: () => undefined,
        }),
        download: async (_url, dest) => {
            const name = /intentic-(.+)\.deb$/u.exec(dest)?.[1] ?? "";
            await writeFile(dest, JSON.stringify({ package: name, name, version: "3" }));
        },
        arch: debianArchitecture(),
        publish: () => undefined,
        entries: async () =>
            [...installed.values()].map((app) => ({
                entry: { id: app.package, name: app.name, note: null, icon: null, argv: [`/usr/bin/${app.package}`] },
                file: join(end.home, `${app.package}.desktop`),
                text: "[Desktop Entry]\n",
                icon: null,
            })),
        owners: async (files) =>
            new Map(
                files
                    .map((path) => [path, path.split("/").at(-1)?.replace(".desktop", "") ?? ""] as const)
                    .filter(([, name]) => installed.get(name)?.byHand !== true),
            ),
        packages: async (names) =>
            new Map(
                names.flatMap((name) =>
                    installed.has(name) ? [[name, { version: installed.get(name)?.version ?? "1", sizeBytes: 1000 }] as const] : [],
                ),
            ),
        debField: async (path, field) => (field === "Package" ? (JSON.parse(await readFile(path, "utf8")) as TestApp).package : undefined),
        sinceBirth: async () => new Set(installed.keys()),
        newer: async (one, other) => Number(one) > Number(other),
        kept: createKeptInstalls(end.history, placedHere),
        processes,
        resolveProgram: async (command) => command,
        listsRead: async () => true,
        gpu: () => false,
        drawing: async () => false,
        openOnDesktop: async () => ({ window: undefined, group: 1 }),
        openOnScreen: async () => ({ group: undefined }),
        quit: {
            processes,
            windows: async () => [],
            close: async () => undefined,
            signal: (pid, signal) => {
                if (programs.delete(pid)) {
                    process.kill(pid, "SIGKILL");
                    return;
                }
                const name = [...running][pid - 10_000_000];
                if (name !== undefined && (signal === "SIGKILL" || !stubborn.has(name))) {
                    running.delete(name);
                }
            },
        },
        notOnScreen: () => undefined,
        openLog: async () => "",
        declarations: {
            declared: async () => declared,
            declare: async (name) => {
                declared.add(name);
                return undefined;
            },
            undeclare: async (name) => void declared.delete(name),
        },
        hold: () => () => undefined,
        workspaceFile: async (path) => join(end.workspace, path),
        appImages: { apps: join(end.home, "none"), entries: join(end.home, "none") },
        onWindows: () => () => undefined,
    };
    const linux = createLinuxApps(system);
    const kind = appKind(
        [
            linuxApps({
                places: { home: end.home, historyRoot: end.history },
                workspaceRoot: end.workspace,
                linux,
                declared: async () => declared,
                steps: {
                    of: async (names) => {
                        const name = names.find((each) => steps.has(each));
                        return name === undefined ? undefined : { name, steps: steps.get(name) ?? "" };
                    },
                    keep: async ({ name, steps: text }: AppSteps, approved) => void steps.set(name, approved ? text : `waiting: ${text}`),
                    drop: async (name) => void steps.delete(name),
                },
                repack: async (name, path) => await writeFile(path, JSON.stringify(installed.get(name))),
                newer: async (one, other) => Number(one) > Number(other),
                buildDropsPackages: async () => old.device,
                kept: keptAs(MARKS, LinuxBeforeSchema),
            }),
        ],
        packingRoom(join(end.history, "copies/packing")),
    );
    const updated = async (): Promise<void> => {
        await Promise.all([...installed.keys()].filter((name) => !declared.has(name)).map(gone));
        await rm(placedHere, { recursive: true, force: true });
    };
    return { end, kind, linux, installed, declared, steps, calls, running, stubborn, programs, updated, old };
};
