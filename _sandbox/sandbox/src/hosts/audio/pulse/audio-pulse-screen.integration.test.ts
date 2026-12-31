import { execFileSync, spawn } from "node:child_process";
import { existsSync, watch } from "node:fs";
import { mkdtemp, open, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { createAudioPulse, pulseSeams } from "./audio-pulse.js";
import { SCREEN_SINK, watchScreenFolder } from "./audio-pulse-screen.js";

// 2026-12-23: every command run into the container leaves `runc-process…` files in the screen's folder, a dozen in forty
// seconds, and each woke the pass that looks for the pipe: an idle daemon was never idle.
test("the screen's folder is heard for its pipe alone, not for what else is written there", async () => {
    const dir = await mkdtemp(join(tmpdir(), "screen-folder-"));
    let heard = 0;
    const stop = watchScreenFolder(join(dir, "sound"), () => (heard += 1));
    // What a watch on the folder says, so the other file is known to have been seen.
    const said: (string | null)[] = [];
    const everything = watch(dir, (_event, name) => said.push(name));
    try {
        await writeFile(join(dir, "runc-process1"), "");
        await waitFor(() => expect(said).toContain("runc-process1"));
        expect(heard).toBe(0);
        // Made under another name and put in place.
        await writeFile(join(dir, "sound.new"), "");
        await rename(join(dir, "sound.new"), join(dir, "sound"));
        await waitFor(() => expect(heard).toBeGreaterThan(0));
    } finally {
        stop();
        everything.close();
        await rm(dir, { recursive: true, force: true });
    }
});

const pulse = requires(existsSync("/usr/bin/pulseaudio") && existsSync("/usr/bin/pacat"), "PulseAudio", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack, which carries PulseAudio",
});

// What the host hears on a FIFO once something plays: one sample of every channel, read as the host reads it, holding
// the FIFO open both ways.
const heardOn = async (fifo: string, channels: number): Promise<number[]> => {
    const file = await open(fifo, "r+");
    try {
        const piece = Buffer.alloc(channels * 2);
        for (;;) {
            let filled = 0;
            while (filled < piece.length) {
                filled += (await file.read(piece, filled, piece.length - filled)).bytesRead;
            }
            const sample = Array.from({ length: channels }, (_, at) => piece.readInt16LE(at * 2));
            if (sample.some((value) => value !== 0)) {
                return sample;
            }
        }
    } finally {
        await file.close();
    }
};

test.skipIf(!pulse.runs)(
    pulse.title("a program plays on as the host's surround comes and goes, and its stereo stays in front"),
    async () => {
        const dir = await mkdtemp(join(tmpdir(), "screen-sink-"));
        const [surround, stereo] = [join(dir, "surround"), join(dir, "sound")];
        const seams = pulseSeams(dir, [surround, stereo]);
        const nothing = async (): Promise<never> => {
            throw new Error("nothing is heard here");
        };
        const audio = createAudioPulse({
            broker: { sources: async () => [], open: nothing, usePulse: () => undefined },
            seams,
            dir,
            logger: { info: () => undefined, warn: () => undefined },
        });
        execFileSync("mkfifo", [stereo]);
        await writeFile(join(dir, "song"), Buffer.from(new Int16Array(96_000).map((_, at) => (at % 2 === 0 ? 1000 : -2000)).buffer));
        await audio.screenPass();
        const player = spawn(
            "sh",
            [
                "-c",
                `while :; do cat "$1"; done | pacat --server "$2" -d ${SCREEN_SINK} --raw --format=s16le --rate=48000 --channels=2`,
                "sh",
                join(dir, "song"),
                `unix:${dir}/pulse.sock`,
            ],
            { stdio: "ignore", detached: true },
        );
        try {
            expect(await heardOn(stereo, 2)).toEqual([1000, -2000]);
            const inputs = async (): Promise<string[]> => (await seams.pactl("list", "short", "sink-inputs"))?.match(/^\d+/gmu) ?? [];
            const before = await inputs();
            expect(before).toHaveLength(1);
            execFileSync("mkfifo", [surround]);
            await audio.screenPass();
            expect(await heardOn(surround, 8)).toEqual([1000, -2000, 0, 0, 0, 0, 0, 0]);
            await rm(surround);
            await audio.screenPass();
            expect(await heardOn(stereo, 2)).toEqual([1000, -2000]);
            expect(await inputs()).toEqual(before);
        } finally {
            process.kill(-(player.pid ?? 0));
            await seams.stop();
            await rm(dir, { recursive: true, force: true });
        }
    },
    30_000,
);
