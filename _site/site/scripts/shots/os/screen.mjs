// A SCREEN WITH NOBODY AT IT, for the programs /os/ shows: Xvfb, drawing on the processor, read from the file it keeps its
// picture in. What runs on it gets a home of its own and none of this shell's variables, since it is somebody else's program.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The picture in an X window dump, which is how Xvfb keeps its screen: a header, a colour map, then rows of BGRX. */
export const readDump = (dump) => {
    const word = (at) => dump.readUInt32BE(at * 4);
    const [header, width, height, stride, colours] = [word(0), word(4), word(5), word(12), word(19)];
    const start = header + colours * 12;
    const data = Buffer.alloc(width * height * 3);
    let to = 0;
    for (let y = 0; y < height; y++) {
        for (let from = start + y * stride, end = from + width * 4; from < end; from += 4) {
            data[to++] = dump[from + 2];
            data[to++] = dump[from + 1];
            data[to++] = dump[from];
        }
    }
    return { data, info: { width, height, channels: 3 } };
};

// Hundredths of a second of processor time a process group has had, by /proc/<pid>/stat.
const worked = (group) => {
    let ticks = 0;
    for (const pid of readdirSync("/proc").filter((name) => /^\d+$/u.test(name))) {
        try {
            const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
            const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
            if (Number(fields[2]) === group) {
                ticks += Number(fields[11]) + Number(fields[12]);
            }
        } catch {
            // It ended while the list was read.
        }
    }
    return ticks;
};

const POLL_MS = 2_500;
/** Polls in a row with the same picture and an idle program before the picture counts as finished. */
const STILL = 3;
const IDLE_TICKS = 25;
/** Polls in a row with another picture before a loading screen counts as over. */
const MOVING = 12;

/** Opens a screen of `size`; `start` runs a program on it, and `stop` ends them all and removes what they left. */
export const openScreen = async ({ width, height }) => {
    const folder = mkdtempSync(join(tmpdir(), "screen-"));
    const home = join(folder, "home");
    mkdirSync(home);
    const args = ["-displayfd", "3", "-screen", "0", `${width}x${height}x24`, "-nocursor", "-fbdir", folder, "+extension", "GLX"];
    const server = spawn("Xvfb", args, { stdio: ["ignore", "ignore", "ignore", "pipe"] });
    const number = await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.once("exit", (code) => reject(new Error(`Xvfb ended with ${code}`)));
        server.stdio[3].once("data", (said) => resolve(String(said).trim()));
    });
    const env = {
        PATH: "/usr/local/bin:/usr/bin:/bin:/usr/games",
        HOME: home,
        XDG_RUNTIME_DIR: folder,
        LANG: "C.UTF-8",
        DISPLAY: `:${number}`,
        LIBGL_ALWAYS_SOFTWARE: "1",
        GALLIUM_DRIVER: "llvmpipe",
        SDL_AUDIODRIVER: "dummy",
        ALSOFT_DRIVERS: "null",
    };
    const running = [];
    const dump = () => readFileSync(join(folder, "Xvfb_screen0"));
    const mark = () => createHash("sha256").update(dump()).digest("hex");

    const start = (command, given, { cwd = home, env: more = {} } = {}) => {
        const log = join(folder, `program-${running.length}.log`);
        const out = openSync(log, "w");
        const program = spawn(command, given, { cwd, env: { ...env, ...more }, stdio: ["ignore", out, out], detached: true });
        closeSync(out);
        program.once("error", () => {});
        running.push(program);
        const alive = () => {
            if (program.pid === undefined || program.exitCode !== null || program.signalCode !== null) {
                throw new Error(`${command} ended before its picture was taken:\n${readFileSync(log, "utf8").slice(-2_000)}`);
            }
        };
        const ended = new Promise((resolve) => program.once("close", resolve));
        return { pid: program.pid, alive, ended };
    };
    const until = async (minutes, what, done) => {
        for (const end = Date.now() + minutes * 60_000; Date.now() < end;) {
            if (await done()) {
                return;
            }
        }
        throw new Error(`${what} within ${minutes} minutes`);
    };

    return {
        display: env.DISPLAY,
        start,
        /** Until the program has drawn all it is going to: the same picture for a while, with nothing left to work out. */
        async finished({ pid, alive }, { minutes = 12 } = {}) {
            const empty = mark();
            let [last, ticks, still] = [empty, worked(pid), 0];
            await until(minutes, "the program never came to rest", async () => {
                await wait(POLL_MS);
                alive();
                const [now, spent] = [mark(), worked(pid)];
                still = now === last && now !== empty && spent - ticks < IDLE_TICKS ? still + 1 : 0;
                [last, ticks] = [now, spent];
                return still >= STILL;
            });
        },
        /** Until every look at the screen, `every` ms apart, finds it changed: the loading is over and something moves. */
        async moving({ alive }, { every, minutes = 12 }) {
            let [last, moved] = [mark(), 0];
            await until(minutes, "nothing moved", async () => {
                await wait(every);
                alive();
                const now = mark();
                moved = now === last ? 0 : moved + 1;
                last = now;
                return moved >= MOVING;
            });
        },
        /** Until a program that ends by itself has. */
        async done({ ended }, { minutes = 5 } = {}) {
            const code = await Promise.race([ended, wait(minutes * 60_000)]);
            if (code !== 0) {
                throw new Error(code === undefined ? `a program ran on for ${minutes} minutes` : `a program ended with ${code}`);
            }
        },
        photograph() {
            const { data, info } = readDump(dump());
            return sharp(data, { raw: info });
        },
        async stop() {
            for (const program of running) {
                try {
                    process.kill(-program.pid, "SIGKILL");
                } catch {
                    // It had ended by itself.
                }
            }
            server.removeAllListeners("exit");
            server.kill();
            await wait(500);
            rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
        },
    };
};
