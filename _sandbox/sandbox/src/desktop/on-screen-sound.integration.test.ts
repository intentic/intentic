import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { packageRoot } from "@intentic/constants/node";
import { z } from "zod";
import { MICROPHONE_SOURCE, SCREEN_SINK } from "../hosts/audio/pulse/audio-pulse.js";

// on-screen points the apps it starts at the sandbox's screen sink only while the host reads that sink's FIFO
// (ic's os/screen/sound.blood, or on Windows its engine/screen.blood) and the sandbox's PulseAudio answers. A private fixture
// stands in for every mount.
const SCRIPT = join(packageRoot(import.meta.url), "bin", "on-screen");
const dir = mkdtempSync(join(tmpdir(), "on-screen-sound-test-"));
const wayland = join(dir, "wayland-0");
const fifo = join(dir, "sound");
const windowsFifo = join(dir, "windows-sound");
const microphone = join(dir, "microphone");
const pulse = join(dir, "pulse.sock");
const script = join(dir, "on-screen");
writeFileSync(
    script,
    readFileSync(SCRIPT, "utf8")
        .replaceAll("/run/intentic/screen/wayland-0", wayland)
        .replaceAll("/run/intentic/screen/sound", fifo)
        .replaceAll("/run/intentic/screen/microphone", microphone)
        .replaceAll("/run/intentic/screen-sound/sound", windowsFifo)
        .replaceAll("/run/intentic/audio/pulse.sock", pulse)
        .replaceAll("/dev/dri/", `${join(dir, "no-dri")}/`),
);
const servers: Server[] = [];

const listen = async (path: string): Promise<void> => {
    const server = createServer();
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(path, resolve));
};

// What an app started by on-screen finds in its environment.
const Seen = z.object({ server: z.string().optional(), sink: z.string().optional(), source: z.string().optional() });
const appSees = (env: NodeJS.ProcessEnv = {}): z.infer<typeof Seen> => {
    const result = spawnSync(
        "sh",
        [
            script,
            process.execPath,
            "-e",
            "console.log(JSON.stringify({ server: process.env.PULSE_SERVER, sink: process.env.PULSE_SINK, source: process.env.PULSE_SOURCE }))",
        ],
        { env: { ...process.env, PULSE_SERVER: undefined, PULSE_SINK: undefined, PULSE_SOURCE: undefined, ...env }, encoding: "utf8" },
    );
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    return Seen.parse(JSON.parse(result.stdout));
};

beforeAll(async () => {
    await listen(wayland);
});

afterAll(async () => {
    await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    rmSync(dir, { recursive: true, force: true });
});

test("apps on the owner's screen play to the screen sink only while the host reads it and the server answers", async () => {
    // No FIFO: the owner's screen plays nothing of this sandbox's, and what the caller had is left as it was.
    expect(appSees()).toEqual({});
    expect(appSees({ PULSE_SERVER: "unix:/elsewhere" })).toEqual({ server: "unix:/elsewhere" });
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
    // A FIFO but no server yet (no PulseAudio in this image): nothing is pointed at a socket that is not there.
    expect(appSees()).toEqual({});
    await listen(pulse);
    expect(appSees({ PULSE_SERVER: "unix:/elsewhere" })).toEqual({ server: `unix:${pulse}`, sink: SCREEN_SINK });
    // Something that is not a FIFO in its place is not the host's pipe.
    rmSync(fifo);
    writeFileSync(fifo, "a regular file is no pipe");
    expect(appSees()).toEqual({});
    // On Windows the pipe has a folder of its own, and counts the same.
    expect(spawnSync("mkfifo", [windowsFifo]).status).toBe(0);
    expect(appSees()).toEqual({ server: `unix:${pulse}`, sink: SCREEN_SINK });
});

// An agent's own commands are told to record silence (audioShellPrefix), and may be what starts the app.
test("apps on the owner's screen record the PC's microphone where the host offers it, whoever starts them", () => {
    const silence = { PULSE_SOURCE: "intentic_silence" };
    expect(appSees(silence)).toEqual({ server: `unix:${pulse}`, sink: SCREEN_SINK });
    expect(spawnSync("mkfifo", [microphone]).status).toBe(0);
    expect(appSees(silence)).toEqual({ server: `unix:${pulse}`, sink: SCREEN_SINK, source: MICROPHONE_SOURCE });
});
