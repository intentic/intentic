import { access, constants, readdir, readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { containerBornAtMs, dpkgInstallsSince } from "../../environment/drift.js";
import { procFile, procLink } from "../../seams/session-processes.js";
import { runCheck } from "../../workload/run-check.js";

/* WHAT THIS CONTAINER SAYS ABOUT ITS PACKAGES AND PROCESSES, for the Linux apps source: dpkg's answers (which package
   owns a desktop entry, its version and size, which files a package put down), the packages installed since the
   container started (the base image's own are the rest), and the process table an app's `running` is read from. Every
   read here answers what it can: a package dpkg does not know is simply absent from the answer. */

interface Ran {
    readonly code: number;
    readonly stdout: string;
}

// dpkg-query exits 1 when one of several names is unknown and still prints the rest, so no exit code is a failure here.
const ran = async (command: string, args: readonly string[]): Promise<Ran> => {
    const outcome = await runCheck({
        argv: [command, ...args],
        timeoutMs: 30_000,
        workload: { class: "command" },
        kind: "probe",
        captureBytes: 16 * 1024 * 1024,
    });
    return { code: outcome.exitCode ?? 1, stdout: outcome.stdout };
};

export interface PackageFacts {
    readonly version: string;
    readonly sizeBytes: number;
}

/** The installed ones of `names`, each with its version and installed size. */
export const installedPackages = async (names: readonly string[]): Promise<ReadonlyMap<string, PackageFacts>> => {
    const unique = [...new Set(names)];
    if (unique.length === 0) {
        return new Map();
    }
    const { stdout } = await ran("dpkg-query", ["-W", "-f=${Package}\t${db:Status-Status}\t${Version}\t${Installed-Size}\n", ...unique]);
    const found = new Map<string, PackageFacts>();
    for (const line of stdout.split("\n")) {
        const [name, status, version = "", size = ""] = line.split("\t");
        if (name !== undefined && name !== "" && status === "installed") {
            const kib = Number(size);
            found.set(name, { version, sizeBytes: Number.isFinite(kib) ? kib * 1024 : 0 });
        }
    }
    return found;
};

/** `dpkg-query -S`'s lines, as file → the first package that owns it, its architecture dropped. Pure. */
export const ownersOf = (output: string): ReadonlyMap<string, string> => {
    const owners = new Map<string, string>();
    for (const line of output.split("\n")) {
        const at = line.indexOf(": /");
        if (at < 1 || line.startsWith("diversion ")) {
            continue;
        }
        const first = line.slice(0, at).split(",")[0]?.trim().split(":")[0];
        if (first !== undefined && first !== "") {
            owners.set(line.slice(at + 2).trim(), first);
        }
    }
    return owners;
};

/** Which package owns each of these files; a file no package owns (a hand-made entry, an AppImage's) is left out. */
export const packageOwners = async (files: readonly string[]): Promise<ReadonlyMap<string, string>> =>
    files.length === 0 ? new Map() : ownersOf((await ran("dpkg-query", ["-S", ...new Set(files)])).stdout);

/** A field of a .deb's control file (`Package`, `Version`), or undefined when the file is no package. */
export const debField = async (file: string, field: string): Promise<string | undefined> => {
    const { code, stdout } = await ran("dpkg-deb", ["-f", file, field]);
    const value = stdout.trim();
    return code === 0 && value !== "" ? value : undefined;
};

/** Whether one Debian version is newer than another, as dpkg orders them. */
export const newerVersion = async (one: string, other: string): Promise<boolean> =>
    (await ran("dpkg", ["--compare-versions", one, "gt", other])).code === 0;

/** Packages installed since this container started and not removed after: what the base image did not bring. */
export const packagesSinceBirth = async (): Promise<ReadonlySet<string>> => {
    const born = await containerBornAtMs();
    const log = (await readFile("/var/log/dpkg.log", "utf8").catch(undefinedIfMissing)) ?? "";
    return new Set(dpkgInstallsSince(log, born));
};

export interface ProcessInfo {
    readonly pid: number;
    readonly parent: number;
    // The process group it runs in: an app this source started leads its own.
    readonly group: number;
    // What it runs, resolved (/proc/<pid>/exe); undefined where it cannot be read.
    readonly exe: string | undefined;
    readonly argv: readonly string[];
}

// /proc/<pid>/stat's fields after the command, whose name may hold spaces and parentheses: state, ppid, pgrp, ...
const statOf = (stat: string): Pick<ProcessInfo, "parent" | "group"> | undefined => {
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const parent = Number(fields[1]);
    const group = Number(fields[2]);
    // A zombie has ended, and only waits for its parent to hear of it.
    return fields[0] !== "Z" && Number.isInteger(parent) && Number.isInteger(group) ? { parent, group } : undefined;
};

/** Every process this container runs now, as far as /proc lets it be read. */
export const processTable = async (procRoot = "/proc"): Promise<readonly ProcessInfo[]> => {
    const pids = (await readdir(procRoot)).filter((name) => /^\d+$/.test(name));
    const read = await Promise.all(
        pids.map(async (pid): Promise<ProcessInfo | undefined> => {
            // A process that ended since the listing, or while it is read, is simply not in the table: installs start and
            // end hundreds, so a table that failed over one would fail over and over while apt runs.
            const stat = statOf(await procFile(join(procRoot, pid, "stat")));
            if (stat === undefined) {
                return undefined;
            }
            const cmdline = await procFile(join(procRoot, pid, "cmdline"));
            const exe = await procLink(join(procRoot, pid, "exe"));
            return { pid: Number(pid), ...stat, exe, argv: cmdline.split("\0").filter((arg) => arg !== "") };
        }),
    );
    return read.filter((entry) => entry !== undefined);
};

// What runs other programs. An entry that starts through one is known by the program it hands it, never by the runner:
// every Python script in the sandbox would read as that app running, and quitting it would end them all.
const RUNNERS =
    /^(?:env|nohup|setsid|sudo|pkexec|(?:ba|da|z)?sh|python[\d.]*|perl|ruby|node|bun|java|gjs|mono|wine\d*|flatpak|xvfb-run|gpu-run|on-screen)$/;

/** The program a desktop entry's command is known by: its own, or the one its runner is handed, or undefined when only
 *  the runner is named (`java -jar app.jar`, `sh -c "…"`), which is then known by the group it was started in. Pure. */
export const knownProgram = (argv: readonly string[]): string | undefined => {
    let rest = argv;
    while (rest[0] !== undefined && RUNNERS.test(basename(rest[0]))) {
        const runner = basename(rest[0]);
        rest = rest.slice(1);
        if (runner === "env") {
            const program = rest.findIndex((word) => !word.includes("="));
            rest = program === -1 ? [] : rest.slice(program);
        }
        if (rest[0]?.startsWith("-") === true) {
            return undefined;
        }
    }
    return rest[0];
};

/** A command as a path: itself when absolute, else the first executable of that name on PATH, links resolved. */
export const resolveProgram = async (command: string, path: string = process.env["PATH"] ?? ""): Promise<string | undefined> => {
    const candidates = isAbsolute(command)
        ? [command]
        : command.includes("/")
          ? []
          : path
                .split(":")
                .filter(isAbsolute)
                .map((dir) => join(dir, command));
    for (const candidate of candidates) {
        const found = await access(candidate, constants.X_OK).then(
            () => true,
            () => false,
        );
        if (found) {
            return realpath(candidate).catch(() => candidate);
        }
    }
    return undefined;
};
