import { execFileSync, spawn } from "node:child_process";
import { existsSync, watch } from "node:fs";
import { mkdtemp, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { createAudioPulse, MICROPHONE_SOURCE, pulseSeams } from "./audio-pulse.js";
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
        const seams = pulseSeams(dir, [surround, stereo], join(dir, "microphone"));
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

// The host's side of the microphone: both FIFOs made, sound written into the first while the second is held open, as
// _hosts/os/capture/capture.c does. `heard` has what each use began and ended with.
const HOST = `
mkfifo "$1/microphone-wanted.new" "$1/microphone.new"
mv "$1/microphone-wanted.new" "$1/microphone-wanted"; mv "$1/microphone.new" "$1/microphone"
exec 4<> "$1/microphone"
while :; do
    head -c 1 < "$1/microphone-wanted" > /dev/null || exit
    echo wanted >> "$1/heard"
    (while :; do cat "$1/said"; sleep 0.01; done >&4) & talks=$!
    cat "$1/microphone-wanted" > /dev/null
    kill $talks; echo rests >> "$1/heard"
done`;

test.skipIf(!pulse.runs || !existsSync("/usr/bin/parec"))(
    pulse.title("a program that names no source hears the PC's microphone, and the host is asked for it only while one records"),
    async () => {
        const dir = await mkdtemp(join(tmpdir(), "microphone-"));
        const seams = pulseSeams(dir, [], join(dir, "microphone"));
        const nothing = async (): Promise<never> => {
            throw new Error("nothing is heard here");
        };
        const audio = createAudioPulse({
            broker: { sources: async () => [], open: nothing, usePulse: () => undefined },
            seams,
            dir,
            logger: { info: () => undefined, warn: () => undefined },
        });
        await writeFile(join(dir, "said"), Buffer.from(new Int16Array(960).map((_, at) => (at % 2 === 0 ? 1000 : -2000)).buffer));
        await writeFile(join(dir, "heard"), "");
        const stop = audio.start();
        const host = spawn("sh", ["-c", HOST, "sh", dir], { stdio: "ignore", detached: true });
        const heard = async (): Promise<string[]> => (await readFile(join(dir, "heard"), "utf8")).split("\n").filter((line) => line !== "");
        const record = (): { readonly samples: Promise<number[]>; readonly stop: () => void } => {
            const program = spawn(
                "parec",
                ["--server", `unix:${dir}/pulse.sock`, "--raw", "--format=s16le", "--rate=48000", "--channels=2", "--latency-msec=20"],
                {
                    stdio: ["ignore", "pipe", "ignore"],
                },
            );
            return {
                samples: new Promise((resolve) =>
                    program.stdout.once("data", (bytes: Buffer) => resolve([bytes.readInt16LE(0), bytes.readInt16LE(2)])),
                ),
                stop: () => void program.kill(),
            };
        };
        try {
            await waitFor(() => expect(audio.status().microphone).toEqual({ name: MICROPHONE_SOURCE, recording: false }));
            const first = record();
            expect(await first.samples).toEqual([1000, -2000]);
            expect(await heard()).toEqual(["wanted"]);
            first.stop();
            await waitFor(async () => expect(await heard()).toEqual(["wanted", "rests"]));
            // Nothing said before is there for whoever records next.
            await writeFile(join(dir, "said"), Buffer.from(new Int16Array(960).fill(300).buffer));
            const second = record();
            expect(await second.samples).toEqual([300, 300]);
            second.stop();
            await waitFor(async () => expect(await heard()).toEqual(["wanted", "rests", "wanted", "rests"]));
        } finally {
            process.kill(-(host.pid ?? 0));
            stop();
            await waitFor(async () => expect(await seams.pactl("info")).toBeUndefined());
            await rm(dir, { recursive: true, force: true });
        }
    },
    30_000,
);
