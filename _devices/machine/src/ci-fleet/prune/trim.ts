import { insideWsl } from "../keeper/disk-hold.js";
import type { FleetSys } from "../sys.js";

/* GIVING FREED SPACE BACK TO WINDOWS. In a WSL distro what a pass removes comes free inside a virtual disk, the distro's
   own or Docker Desktop's, and stays on C: until the guest discards the blocks; on a sparse disk (omen's both are) the
   discard returns them at once. So a pass there ends with `fstrim` on both, and only then is what C: has free the pass's
   result. Until 2026-12-22 this was wsl-maintenance.ps1's alone, which ran only while somebody was signed in, and on
   omen Docker Desktop's disk had kept 225.8 GB of freed blocks on C: by the time somebody ran it. ext4 remembers what it
   already discarded, so a pass that freed nothing costs seconds (6.6 s and 5 s on omen under load 17). A native Linux host
   trims itself (fstrim.timer).

   Docker Desktop's data disk is mounted in its own VM, out of the distro's sight, and a bind mount asked for here would
   name a folder of the distro's. An anonymous volume is on that disk whoever asks, and trimming it trims the whole
   filesystem; `--rm` takes the volume with the container. */

const BINFMT_DIR = "/proc/sys/fs/binfmt_misc";
const TRIM_MS = 10 * 60_000;
// The memory guard's image as well (memory/memory-guard.ts).
const TRIM_IMAGE = "alpine:3";

export const DOCKER_TRIM_ARGS: readonly string[] = ["run", "--rm", "--privileged", "--network", "none", "--volume", "/t", TRIM_IMAGE, "fstrim", "-v", "/t"];

/** Whether this is a WSL distro, whose disks are files on Windows' drive. */
export const onWindows = async (sys: Pick<FleetSys, "list">, distroEnv: string | undefined = process.env["WSL_DISTRO_NAME"]): Promise<boolean> =>
    insideWsl(await sys.list(BINFMT_DIR), distroEnv);

/** Trims the distro's disk and Docker Desktop's: a line each, or a throw naming the one that did not. */
export const trimDisks = async (sys: Pick<FleetSys, "run">): Promise<string[]> => {
    const lines: string[] = [];
    const problems: string[] = [];
    for (const [name, command, args] of [
        ["the distro's disk", "fstrim", ["-v", "/"]],
        ["Docker's disk", "docker", DOCKER_TRIM_ARGS],
    ] as const) {
        // one after the other: both read the same drive
        const trimmed = await sys.run(command, args, { timeoutMs: TRIM_MS });
        const said = `${trimmed.stdout}\n${trimmed.stderr}`.split(/\r?\n/u).findLast((line) => line.trim() !== "")?.trim() ?? "";
        if (trimmed.status === 0) {
            lines.push(`trimmed ${name}: ${said}`);
        } else {
            problems.push(`could not trim ${name}: ${said === "" ? (trimmed.status === null ? "it did not finish" : `exit ${trimmed.status}`) : said}`);
        }
    }
    if (problems.length > 0) {
        throw new Error([...lines, ...problems].join("; "));
    }
    return lines;
};
