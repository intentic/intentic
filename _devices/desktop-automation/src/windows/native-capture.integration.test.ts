import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePng } from "../png.js";
import { DesktopError } from "../types.js";
import { nativeCapture, nativeDisplays, nativeLauncher, parseNativeDisplays, rawToPixels } from "./native-capture.js";

// The launcher's raw rows become the PNG every caller reads. A launcher that is absent or too old to capture is said
// so, with how to get one, since the script that used to answer instead is the one Defender refuses as malware.

const raw = (width: number, height: number, bgrx: number[]): Buffer => {
    const head = Buffer.alloc(12);
    head.write("IRAW", 0, "latin1");
    head.writeUInt32LE(width, 4);
    head.writeUInt32LE(height, 8);
    return Buffer.concat([head, Buffer.from(bgrx)]);
};

test("pixels the launcher stores blue first come back in RGB order, rows kept", () => {
    const pixels = rawToPixels(raw(2, 1, [10, 20, 30, 0, 40, 50, 60, 0]));
    expect(pixels).toEqual({ width: 2, height: 1, data: new Uint8Array([30, 20, 10, 60, 50, 40]) });
});

test("anything that is not a whole raw image reads as none", () => {
    expect(rawToPixels(Buffer.from("PNG and more"))).toBeUndefined();
    expect(rawToPixels(raw(2, 2, [1, 2, 3, 0]))).toBeUndefined();
    expect(rawToPixels(raw(0, 1, []))).toBeUndefined();
});

test("no launcher beside the binary is a capture that says what is missing and how to get it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "native-capture-"));
    try {
        expect(nativeLauncher(join(dir, "intentic-machine.exe"))).toBeUndefined();
        writeFileSync(join(dir, "intentic-launch.exe"), "");
        expect(nativeLauncher(join(dir, "intentic-machine.exe"))).toBe(join(dir, "intentic-launch.exe"));
        const missing = await nativeCapture(join(dir, "shot.raw"), undefined, undefined).catch((error: unknown) => error);
        expect(missing).toBeInstanceOf(DesktopError);
        expect(String(missing)).toMatch(/intentic-launch\.exe, which takes screenshots on Windows, is not beside this agent\. .*updating the agent/u);
        expect(await nativeDisplays(undefined)).toBeUndefined();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// A stand-in launcher: a script that writes the raw file it is asked for, or refuses as an older launcher does.
test("a launcher's raw file comes back as a PNG; an older launcher and a failed capture are each said as such", async () => {
    const dir = mkdtempSync(join(tmpdir(), "native-capture-"));
    try {
        const writer = join(dir, "writer.sh");
        const bytes = raw(1, 1, [1, 2, 3, 0]).toString("base64");
        writeFileSync(writer, `#!/bin/sh\necho ${bytes} | base64 -d > "$2"\n`, { mode: 0o755 });
        const png = await nativeCapture(join(dir, "a.raw"), { x: 0, y: 0, width: 1, height: 1 }, writer);
        if (!Buffer.isBuffer(png)) {
            throw new Error(`expected a PNG, got ${String(png)}`);
        }
        expect(decodePng(png)).toEqual({ width: 1, height: 1, data: new Uint8Array([3, 2, 1]) });

        const old = join(dir, "old.sh");
        writeFileSync(old, `#!/bin/sh\necho "expected --log first. usage: intentic-launch --log <file>" >&2\nexit 1\n`, { mode: 0o755 });
        await expect(nativeCapture(join(dir, "b.raw"), undefined, old)).rejects.toThrow(
            /the intentic-launch\.exe beside this agent is older than it and cannot take screenshots\. .*updating the agent/u,
        );
        expect(await nativeDisplays(old)).toBeUndefined();

        const locked = join(dir, "locked.sh");
        writeFileSync(locked, `#!/bin/sh\necho "could not copy the screen (BitBlt): the desktop may be locked" >&2\nexit 1\n`, { mode: 0o755 });
        await expect(nativeCapture(join(dir, "c.raw"), undefined, locked)).rejects.toThrow(
            "Could not capture the screen. intentic-launch.exe: could not copy the screen (BitBlt): the desktop may be locked",
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// What the launcher printed on rog and omen (2026-12-08), and a monitor left of the primary, which starts the desktop.
test("the launcher's monitor lines read as displays, and a line that is not one is skipped", async () => {
    expect(parseNativeDisplays("0 0 2560 1600 1 \\\\.\\DISPLAY1\r\n")).toEqual([
        { name: "\\\\.\\DISPLAY1", primary: true, bounds: { x: 0, y: 0, width: 2560, height: 1600 } },
    ]);
    expect(parseNativeDisplays("1920 0 3840 2160 1 \\\\.\\DISPLAY1\n0 120 1920 1080 0 \\\\.\\DISPLAY2\nnoise\n5 5 0 10 0 empty\n")).toEqual([
        { name: "\\\\.\\DISPLAY1", primary: true, bounds: { x: 1920, y: 0, width: 3840, height: 2160 } },
        { name: "\\\\.\\DISPLAY2", primary: false, bounds: { x: 0, y: 120, width: 1920, height: 1080 } },
    ]);

    const dir = mkdtempSync(join(tmpdir(), "native-capture-"));
    try {
        const lister = join(dir, "lister.sh");
        writeFileSync(lister, `#!/bin/sh\n[ "$1" = --displays ] || exit 1\nprintf '0 0 1920 1080 1 DISPLAY5\\n'\n`, { mode: 0o755 });
        expect(await nativeDisplays(lister)).toEqual([{ name: "DISPLAY5", primary: true, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }]);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
