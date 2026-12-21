import { access, constants, readdir, readFile, readlink, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { containerBornAtMs, dpkgInstallsSince } from "../../environment/drift.js";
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

/** Packages installed since this container started and not removed after: what the base image did not bring. */
export const packagesSinceBirth = async (): Promise<ReadonlySet<string>> => {
    const born = await containerBornAtMs();
    const log = (await readFile("/var/log/dpkg.log", "utf8").catch(undefinedIfMissing)) ?? "";
    return new Set(dpkgInstallsSince(log, born));
};

export interface ProcessInfo {
    readonly pid: number;
    // The process group it runs in: an app this source started leads its own.
    readonly group: number;
    // What it runs, resolved (/proc/<pid>/exe); undefined where it cannot be read.
    readonly exe: string | undefined;
    readonly argv: readonly string[];
}

// /proc/<pid>/stat's fields after the command, whose name may hold spaces and parentheses: state, ppid, pgrp, ...
const groupOf = (stat: string): number | undefined => {
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const group = Number(fields[2]);
    return Number.isInteger(group) ? group : undefined;
};

/** Every process this container runs now, as far as /proc lets it be read. */
export const processTable = async (procRoot = "/proc"): Promise<readonly ProcessInfo[]> => {
    const pids = (await readdir(procRoot)).filter((name) => /^\d+$/.test(name));
    const read = await Promise.all(
        pids.map(async (pid): Promise<ProcessInfo | undefined> => {
            // A process that ended since the listing is simply not in the table.
            const stat = await readFile(join(procRoot, pid, "stat"), "utf8").catch(undefinedIfMissing);
            const group = stat === undefined ? undefined : groupOf(stat);
            if (group === undefined) {
                return undefined;
            }
            const cmdline = (await readFile(join(procRoot, pid, "cmdline"), "utf8").catch(undefinedIfMissing)) ?? "";
            // A kernel thread has no program to link to, and one that ended since has none any more.
            const exe = await readlink(join(procRoot, pid, "exe")).catch(undefinedIfMissing);
            return { pid: Number(pid), group, exe, argv: cmdline.split("\0").filter((arg) => arg !== "") };
        }),
    );
    return read.filter((entry) => entry !== undefined);
};

/** A command as a path: itself when absolute, else the first executable of that name on PATH, links resolved. */
export const resolveProgram = async (command: string, path: string = process.env["PATH"] ?? ""): Promise<string | undefined> => {
    const candidates = isAbsolute(command) ? [command] : command.includes("/") ? [] : path.split(":").filter(isAbsolute).map((dir) => join(dir, command));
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
