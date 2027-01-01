import { mkdir, mkdtemp, readdir, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { keepCameras } from "./screen-camera.js";

test("the host's camera is in /dev for as long as the host has it there, beside the sandbox's own", async () => {
    const dir = await mkdtemp(join(tmpdir(), "screen-camera-"));
    const [folder, dev] = [join(dir, "camera"), join(dir, "dev")];
    await Promise.all([mkdir(folder), mkdir(dev)]);
    // One the sandbox has by itself, another program's file, and one the host offers from before the daemon started.
    await Promise.all([writeFile(join(dev, "video0"), ""), writeFile(join(dev, "null"), ""), writeFile(join(folder, "video9"), "")]);
    const warned: unknown[] = [];
    const stop = keepCameras({ warn: (...said: unknown[]) => void warned.push(said) }, folder, dev);
    try {
        await waitFor(async () => expect((await readdir(dev)).toSorted()).toEqual(["null", "video0", "video9"]));
        expect(await readlink(join(dev, "video9"))).toBe(join(folder, "video9"));
        // The host made it anew under another number, and offers one whose number is taken here.
        await rm(join(folder, "video9"));
        await Promise.all([writeFile(join(folder, "video8"), ""), writeFile(join(folder, "video0"), ""), writeFile(join(folder, "other"), "")]);
        await waitFor(async () => expect((await readdir(dev)).toSorted()).toEqual(["null", "video0", "video8"]));
        await expect(readlink(join(dev, "video0"))).rejects.toThrow();
        expect(warned).toEqual([]);
    } finally {
        stop();
        await rm(dir, { recursive: true, force: true });
    }
});

test("a sandbox whose computer has no camera for it is left alone", () => {
    const warned: unknown[] = [];
    keepCameras({ warn: (...said: unknown[]) => void warned.push(said) }, "/nowhere/camera", "/nowhere/dev")();
    expect(warned).toEqual([]);
});
