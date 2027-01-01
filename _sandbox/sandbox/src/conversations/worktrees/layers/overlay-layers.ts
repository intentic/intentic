import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { keyedLock } from "@intentic/base/async";
import { isMissing } from "@intentic/base/errors";

// The overlay layers an isolated turn's mirrors are mounted from (isolation.ts, and the fenced sandbox's bwrap overlays in
// turn-sandbox.ts over the same dirs): how their options are spelled, and how a layer is made ready to mount again,
// volatile where the kernel allows it.

// A bind kept one st_dev, letting pnpm hardlink installs into tracked files; an overlay copies-up on first write
// instead, and a cross-device hardlink throws EXDEV.
// Shown by `mount`/`df`; named for what it is rather than another anonymous `overlay` row.
export const OVERLAY_FS_NAME = "intentic-modules";

// Overlay options are one comma-separated word; the kernel splits on `,`/`:` with no escaping. Refuses a path
// containing either, so a collision fails loudly (`set -e`) instead of silently mounting the wrong thing.
export const overlayOptions = (lower: string, upper: string, work: string): string => {
    for (const path of [lower, upper, work]) {
        if (path.includes(",") || path.includes(":")) {
            throw new Error(`turn isolation: overlay path cannot contain "," or ":", ${path}`);
        }
    }
    return `lowerdir=${lower},upperdir=${upper},workdir=${work}`;
};

/** Whether `attempt` succeeds over a scratch overlay's four directories in `dir`, made fresh and removed again: how each capability here is probed. */
export const probeOverlay = async (
    dir: string,
    attempt: (parts: { readonly lower: string; readonly upper: string; readonly work: string; readonly merged: string }) => Promise<unknown>,
    failed: (error: unknown) => void = () => undefined,
): Promise<boolean> => {
    const parts = { lower: join(dir, "lower"), upper: join(dir, "upper"), work: join(dir, "work"), merged: join(dir, "merged") };
    try {
        await rm(dir, { recursive: true, force: true });
        for (const part of Object.values(parts)) {
            await mkdir(part, { recursive: true });
        }
        await attempt(parts);
        return true;
    } catch (error) {
        // any failure is the answer: this container cannot do it now.
        failed(error);
        return false;
    } finally {
        // the probe's scratch is removed again by the next probe's first step.
        await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
};

// The kernel's id for this boot. A layer mounted volatile is trusted again only within the boot that wrote it.
const BOOT_ID = "/proc/sys/kernel/random/boot_id";
// Beside a layer's upper and work: the boot it was last mounted volatile in.
const LAYER_BOOT = "volatile-boot";

const readTrimmed = (path: string): Promise<string | undefined> =>
    readFile(path, "utf8").then(
        (text) => text.trim(),
        // an absent file is the answer here (no boot recorded, or a kernel that names none).
        () => undefined,
    );

// This boot, as the kernel names it (BOOT_ID), or undefined where it names none.
export const currentBoot = (): Promise<string | undefined> => readTrimmed(BOOT_ID);

// Volatile overlays skip every sync to the upper filesystem, the one on unmount included, which otherwise costs a full
// syncfs of /history per overlay: a turn's 157 of them took 21 s to tear down on a busy disk (2026-10-13, measured),
// against 30 to 50 ms volatile. The price is that writes still in memory when the machine goes down are lost, so the
// kernel leaves a marker in the work dir and refuses the layer until it is cleared. Cleared here within the boot that
// wrote it, which nothing interrupted; a layer last mounted volatile in an earlier boot is thrown away and starts
// empty, since what it holds (installs and build output over the main checkout's) is rebuilt, and half-written it would
// be wrong without saying so.
// `durable` readies a layer about to be mounted WITHOUT `volatile`: the fenced sandbox's bwrap overlays (turn-sandbox.ts)
// over the same layer dirs. The kernel refuses a marked work dir however the next mount is made (2026-11-05: every turn
// of a conversation moved into the jail failed on "Can't make overlay mount … Invalid argument"), so it is cleared the
// same way, but no boot is recorded: a layer only ever mounted durable has nothing to lose to a crash and keeps across boots.
export const prepareLayer = async (layer: string, boot: string | undefined, mount: "volatile" | "durable" = "volatile"): Promise<"kept" | "discarded"> => {
    const recorded = await readTrimmed(join(layer, LAYER_BOOT));
    const stale = recorded !== undefined && recorded !== boot;
    if (stale) {
        await rm(join(layer, "upper"), { recursive: true, force: true });
        await rm(join(layer, "work"), { recursive: true, force: true });
        await rm(join(layer, LAYER_BOOT), { force: true });
    } else {
        await rm(join(layer, "work", "work", "incompat"), { recursive: true, force: true });
    }
    await mkdir(join(layer, "upper"), { recursive: true });
    await mkdir(join(layer, "work"), { recursive: true });
    if (mount === "volatile" && boot !== undefined && (stale || recorded !== boot)) {
        await writeFile(join(layer, LAYER_BOOT), `${boot}\n`);
    }
    return stale ? "discarded" : "kept";
};

/**
 * One start at a time per conversation, keyed by where its layers live: from readying them (prepareLayer) until they are
 * mounted. Two at once each clear the marker, then the first mount writes it again and the kernel refuses every overlay
 * of the second. 2026-12-28: that disarmed a watch whose check met another start; a turn that meets one would have
 * its installs set aside as broken (layer-repair.ts). A checkout joining a running turn (isolation.ts uncoverIn) mounts
 * outside it: it can run within a start of its own, and touches that checkout's layers alone.
 */
export const oneMountAtATime = keyedLock<string>();

// Where a layer's upper and work go when they are set aside: inside the layer, so they go with the conversation's
// overlays when its checkout is removed, and named by when, so a second repair never meets the first.
const SET_ASIDE = "set-aside";

/**
 * Sets a layer's upper and work aside for fresh ones, the anchor's one repair of a mount the kernel refused (isolation.ts
 * startAnchor). Moved, never deleted: an earlier turn's sandbox that still runs something the person kept (a dev server)
 * may have them mounted, and a rename leaves that mount reading the same directories. What the layer held over the main
 * checkout's (the conversation's own installs and builds) is gone from the next mount, and rebuilt by the next install.
 * Answers whether the layer held anything to set aside.
 */
export const setLayerAside = async (layer: string, stamp: string): Promise<boolean> => {
    const aside = join(layer, SET_ASIDE, stamp);
    let moved = false;
    for (const part of ["upper", "work"]) {
        try {
            await mkdir(aside, { recursive: true });
            await rename(join(layer, part), join(aside, part));
            moved = true;
        } catch (error) {
            if (!isMissing(error)) {
                throw error;
            }
        }
    }
    await rm(join(layer, LAYER_BOOT), { force: true });
    return moved;
};
