import type { ChildProcess } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnAs } from "../../workload/workload-class.js";

/* HOW A SOUND SERVER OF THE SANDBOX'S RUNS (2026-12-31): the displays' one (cast-audio.ts) and the one its programs play
   into and record from (hosts/audio/pulse/audio-pulse.ts), each a PulseAudio on `pulse.sock` in a folder of its own.

   PulseAudio's own way to turn a song's 44.1 kHz into the 48 the servers run at is made for the processors of 2010:
   measured on PulseAudio 17, it takes 2.7 dB off 18 kHz and 8.6 off 20, and leaves false tones at -44 to -63 dB. Its best
   is flat to 20 kHz with none above -129. And it plays stereo on every speaker a sink has, so a song on the eight channels of
   the owner's surround (audio-pulse-screen.ts) would come from the walls too: what has two channels plays on two. */

export const PULSEAUDIO = "/usr/bin/pulseaudio";
const SETTINGS = `resample-method = speex-float-10
remixing-use-all-sink-channels = no
`;

export const soundSocketOf = (dir: string): string => join(dir, "pulse.sock");

/** Starts one, detached, so a daemon restart finds it still running. It never exits on idle. */
export const spawnSoundServer = async (dir: string): Promise<ChildProcess> => {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const settings = join(dir, "daemon.conf");
    await writeFile(settings, SETTINGS);
    // -n: no default script, so nothing reaches for a sound card, D-Bus or X; anonymous auth on a socket only the
    // sandbox's own processes reach.
    const child = spawnAs(
        { class: "service" },
        PULSEAUDIO,
        [
            "--daemonize=no",
            "-n",
            "--exit-idle-time=-1",
            "--use-pid-file=no",
            "--disable-shm=yes",
            "--log-target=stderr",
            "--log-level=error",
            "-L",
            `module-native-protocol-unix socket=${soundSocketOf(dir)} auth-anonymous=1`,
        ],
        { detached: true, stdio: "ignore", env: { ...process.env, HOME: dir, PULSE_CONFIG: settings } },
    );
    child.unref();
    return child;
};
