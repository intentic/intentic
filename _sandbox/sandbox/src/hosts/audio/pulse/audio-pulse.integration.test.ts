import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { closeSync, constants, openSync, readSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { createAudioPulse, pulseSeams, SCREEN_SINK } from "./audio-pulse.js";

/* THE SCREEN SINK ON A REAL PULSEAUDIO (2026-12-07). The daemon's own code and the real pulseaudio and pactl: a FIFO made
   as ic's os/screen/sound.rs makes it and held open the way it holds it, read here in its place. What the fake pactl
   in audio-pulse.test.ts cannot say: that PulseAudio takes the sink's arguments as written (the quoted properties),
   that a stream played into the sink comes out of the FIFO as the stream's own samples, and that an idle sink stops
   writing within about a second so the host's stream ends. A read-only mount of the folder, as a sandbox has it, was
   measured by hand the same day (`unshare -rm`, a bind mount remounted read-only): mkfifo answers EEXIST there and
   module-pipe-sink's open for reading and writing succeeds. */

const has = (program: string): boolean => spawnSync("sh", ["-c", `command -v ${program}`]).status === 0;
const tools = requires(has("pulseaudio") && has("pactl") && has("pacat") && has("mkfifo"), "PulseAudio's pulseaudio, pactl and pacat", {
    absentOnCi: "the sandbox lane's runner has no PulseAudio; the sandbox image's browser pack carries it",
});

const sleep = async (ms: number): Promise<void> => await new Promise((resolve) => setTimeout(resolve, ms));

// Everything the FIFO holds now, read without blocking, as the host's thread reads it.
const drain = (fd: number): Buffer => {
    const parts: Buffer[] = [];
    const chunk = Buffer.alloc(65_536);
    for (;;) {
        try {
            const read = readSync(fd, chunk, 0, chunk.length, null);
            if (read <= 0) {
                break;
            }
            parts.push(Buffer.from(chunk.subarray(0, read)));
        } catch {
            // allow(silent-catch): EAGAIN is the FIFO empty, which is where a drain ends.
            break;
        }
    }
    return Buffer.concat(parts);
};

const nonzero = (bytes: Buffer): number => bytes.reduce((count, byte) => count + (byte === 0 ? 0 : 1), 0);

test.skipIf(!tools.runs)(
    tools.title("a stream played into the screen sink comes out of the host's FIFO as its samples, and an idle sink stops writing"),
    async () => {
        const dir = await mkdtemp(join(tmpdir(), "screen-sink-"));
        const fifo = join(dir, "sound");
        expect(spawnSync("mkfifo", ["-m", "0600", fifo]).status).toBe(0);
        // The host's end: read and write, so it never reads as ended, and never blocks.
        const host = openSync(fifo, constants.O_RDWR | constants.O_NONBLOCK);
        const seams = pulseSeams(join(dir, "audio"), [fifo]);
        const audio = createAudioPulse({
            broker: { sources: async () => [], open: async () => { throw new Error("no source"); }, usePulse: () => undefined },
            seams,
            dir: join(dir, "audio"),
            logger: { info: () => undefined, warn: () => undefined },
        });
        let player: ChildProcess | undefined;
        try {
            await audio.screenPass();
            expect(audio.status()).toMatchObject({ running: true, screenSink: SCREEN_SINK });
            const sinks = (await seams.pactl("list", "sinks")) ?? "";
            expect(sinks).toContain(`Name: ${SCREEN_SINK}`);
            expect(sinks).toContain('module-suspend-on-idle.timeout = "1"');
            expect(sinks).toContain('device.description = "Speakers"');
            // Nothing plays: within about a second the sink is suspended and writes nothing at all.
            await sleep(2_500);
            drain(host);
            await sleep(500);
            expect(drain(host).length).toBe(0);
            // A stream of 0x41 bytes played as raw s16le stereo reaches the FIFO as exactly those samples. A short latency, so
            // pacat starts playing before it has buffered its default two seconds.
            player = spawn("pacat", ["--server", `unix:${join(dir, "audio", "pulse.sock")}`, "--playback", "--raw", "--format=s16le", "--rate=48000", "--channels=2", "--latency-msec=50", `--device=${SCREEN_SINK}`], {
                stdio: ["pipe", "ignore", "ignore"],
            });
            const tone = Buffer.alloc(192_000, 0x41);
            player.stdin?.write(tone);
            // Drained every 20 ms as the host reads it (the FIFO itself holds only 64 KiB), until a quarter second of it came.
            const parts: Buffer[] = [];
            await waitFor(
                () => {
                    parts.push(drain(host));
                    expect(nonzero(Buffer.concat(parts))).toBeGreaterThan(48_000);
                },
                { timeout: 5_000, interval: 20 },
            );
            const heard = Buffer.concat(parts);
            expect(heard.filter((byte) => byte !== 0 && byte !== 0x41).length).toBe(0);
            player.kill();
            player = undefined;
            // The stream gone, the sink is idle again and stops writing.
            await sleep(2_500);
            drain(host);
            await sleep(500);
            expect(drain(host).length).toBe(0);
            // The host takes its FIFO away: the sink goes, and the server with it.
            await rm(fifo);
            await audio.screenPass();
            expect(audio.status()).toEqual({ running: false, sources: [] });
            expect(await seams.pactl("info")).toBeUndefined();
        } finally {
            player?.kill();
            await seams.stop();
            closeSync(host);
            await rm(dir, { recursive: true, force: true });
        }
    },
    30_000,
);
