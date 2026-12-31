import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Box, type BoxOptions } from "./box.js";
import { builtInside } from "./docker.js";

// A sandbox with a share in its workspace whose server goes away: the daemon starts and rests without it, and it is
// mounted, already silent, when a case asks for it.

const PROGRAM = "/faults/hung-share";

export const hungShareBox = async (options: BoxOptions): Promise<Box> =>
    Box.ready({
        ...options,
        // Docker Desktop's engine and the runners' both have the device; the image's own capabilities do the rest.
        flags: [...(options.flags ?? []), "--device=/dev/fuse"],
        files: [
            ...(options.files ?? []),
            {
                to: PROGRAM,
                mode: 0o755,
                content: await builtInside(
                    options.image,
                    options.run,
                    "gcc -O2 -x c -o /tmp/built -",
                    readFileSync(join(import.meta.dirname, "hung-share.c"), "utf8"),
                ),
            },
        ],
    });

/** Where it is mounted, in the workspace. */
export const HUNG_SHARE = "share";

/** Mounts it. From then on whoever touches it waits for good. */
export const hangShare = async (box: Box): Promise<void> => {
    await box.exec(`mkdir -p /work/${HUNG_SHARE} && (setsid ${PROGRAM} /work/${HUNG_SHARE} > /faults/hung-share.log 2>&1 &)`);
    for (let tries = 0; tries < 50; tries += 1) {
        const said = await box.exec("cat /faults/hung-share.log");
        if (said.includes("mounted")) {
            return;
        }
        if (said.trim() !== "") {
            throw new Error(`the share could not be mounted: ${said.trim()}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("the share was never mounted");
};
