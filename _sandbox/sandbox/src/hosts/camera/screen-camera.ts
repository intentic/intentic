import { type FSWatcher, watch } from "node:fs";
import { lstat, readdir, readlink, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import { nudgedPass } from "../../workload/nudged-pass.js";

/* THE PC'S CAMERA IN /dev (2027-01-01), in a sandbox that runs on an Intentic OS PC: for a call in an app on the owner's
   screen. The host makes a camera for this sandbox alone and puts its device file into CAMERA_FOLDER
   (_hosts/ic/src/os/devices/cameras.blood), which it may do and undo while the container runs. Programs look for cameras in
   /dev, each in its own way and none of them elsewhere, so a link there leads to each. What the camera shows, and when its
   owner is asked, is the host's: an app that finds it sees a dark picture until the answer is yes. */

const CAMERA_FOLDER = "/run/intentic/camera";
const CAMERA = /^video\d+$/u;

/** `dev` with a link to every camera in `folder`, and none left of one that is gone. A camera the sandbox has of its own stays. */
const linkCameras = async (folder: string, dev: string): Promise<void> => {
    const [offered, there] = await Promise.all([readdir(folder).catch(() => []), readdir(dev)]);
    const linked = new Set<string>();
    for (const name of there.filter((one) => CAMERA.test(one))) {
        const path = join(dev, name);
        if ((await lstat(path)).isSymbolicLink() && (await readlink(path)) === join(folder, name)) {
            linked.add(name);
        }
    }
    const cameras = offered.filter((name) => CAMERA.test(name));
    await Promise.all([
        ...[...linked].filter((name) => !cameras.includes(name)).map((name) => rm(join(dev, name), { force: true })),
        ...cameras.filter((name) => !there.includes(name)).map((name) => symlink(join(folder, name), join(dev, name))),
    ]);
};

/** The links kept while the daemon runs, on what the folder says alone: a container made without it never gets one. */
export const keepCameras = (logger: Pick<Logger, "warn">, folder: string = CAMERA_FOLDER, dev = "/dev"): (() => void) => {
    const failed = (error: Error): void => logger.warn({ err: error }, "camera: the computer's camera could not be put into /dev");
    const pass = nudgedPass(() => linkCameras(folder, dev), { failed });
    let watcher: FSWatcher;
    try {
        watcher = watch(folder, pass.nudge);
    } catch {
        // no such folder means this sandbox's computer gives it no camera.
        return () => undefined;
    }
    watcher.on("error", () => watcher.close());
    pass.start();
    void pass.run().catch(failed);
    return () => {
        watcher.close();
        pass.stop();
    };
};
