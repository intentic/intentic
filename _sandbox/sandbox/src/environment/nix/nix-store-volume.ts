import { join } from "node:path";
import { pathExists, readTextIfExists } from "@intentic/base/fs";

/* WHETHER THIS SANDBOX'S NIX STORE LIVES ON A VOLUME, as the daemon reads it (2026-12-09). ic mounts the sandbox's own
   volume (intentic-nix-<slug>) at /nix on every container it makes, but only from the release after 1.444.0: an older
   ic's recreate runs the container without it, and the store is left detached in the volume. So before the daemon hands
   a recreate to a device (src/hosts/flows/nix-volume-gate.ts) it asks this: is /nix the volume now, or does the history
   volume remember that it was (`environment nix` writes that mark the first time it sees the volume:
   bin/environment-nix-store.mjs, "THE STORE'S VOLUME, REMEMBERED", which reads both the same way)? */

// bin/environment-nix-store.mjs VOLUME_MARK, under the history volume every recreate keeps.
export const NIX_VOLUME_MARK = "environment-nix-store.json";
const MOUNTINFO = "/proc/self/mountinfo";

/** The root of what is mounted at /nix (the last mount there wins, as the kernel shows it), undefined for none. Pure. */
export const nixMountRoot = (mountinfo: string): string | undefined => {
    let root: string | undefined;
    for (const line of mountinfo.split("\n")) {
        const fields = line.split(" ");
        if (fields[4] === "/nix") {
            root = fields[3];
        }
    }
    return root;
};

/**
 * Whether a mount root is the sandbox's own volume rather than the /history/nix bind a container that may mount makes
 * in its place (whose root is a `nix` folder; a volume's is its data folder). Pure.
 */
export const isNixVolumeRoot = (root: string | undefined): boolean => root !== undefined && (root === "/" || !root.endsWith("/nix"));

/**
 * Whether something is mounted at /nix now (the volume, or the /history/nix bind): a store `environment nix` can use.
 * Under INTENTIC_NIX_ROOT (a suite's own folder, as nix-profile.ts reads the profile) whether that root holds a store, so
 * a suite's answer never depends on the /nix of the machine running it.
 */
export const nixStoreHere = async (mountinfo: string = MOUNTINFO): Promise<boolean> => {
    const given = process.env["INTENTIC_NIX_ROOT"];
    return given === undefined ? nixMountRoot((await readTextIfExists(mountinfo)) ?? "") !== undefined : await pathExists(join(given, "store"));
};

export type NixStoreVolume = "mounted" | "detached";

/**
 * `mounted` while /nix is the volume, `detached` while it is not and the history volume remembers it was, undefined for
 * a sandbox whose store never lived on one (no store, or the /history/nix bind). The paths are parameters for a suite.
 */
export const readNixStoreVolume = async ({
    historyRoot,
    mountinfo = MOUNTINFO,
}: {
    readonly historyRoot: string;
    readonly mountinfo?: string;
}): Promise<NixStoreVolume | undefined> => {
    if (isNixVolumeRoot(nixMountRoot((await readTextIfExists(mountinfo)) ?? ""))) {
        return "mounted";
    }
    return historyRoot !== "" && (await pathExists(join(historyRoot, NIX_VOLUME_MARK))) ? "detached" : undefined;
};
