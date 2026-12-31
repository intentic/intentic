// ONE START OF INTENTIC BROWSER: its windows' program on an engine, with a profile nobody used yet, told what to do as the
// app tells it (../check/windows.ts checks that it does as told; here it is only timed).
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chownSync, closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import { Frames, framed } from "../check/wire.ts";
import { family, isRunning } from "./processes.ts";
import type { Screen } from "./screen.ts";

/** What is compared: an engine's folder, the windows' program and what that is started with besides. */
export interface Side {
    readonly engine: string;
    readonly program: string;
    readonly switches: readonly string[];
}

const NOBODY = 65_534;
const isRoot = process.getuid?.() === 0;
const WINDOW = "browser-1";
const AREA = { x: 20, y: 20, width: 1300, height: 900 };
/** How much of the window's top is the strip's. */
const STRIP = 60;
const PLACE = { x: 0, y: STRIP, width: AREA.width, height: AREA.height - STRIP, viewport: AREA.width, tall: AREA.height };
/** A point of the screen every page has nothing but its own colour at. */
const LOOKED_AT = { x: AREA.x + 8, y: AREA.y + STRIP + 8 } as const;
const STRIP_PAGE = `<!doctype html><title>strip</title><body style="margin:0;height:${STRIP}px;background:#303030"><script>
fetch("/__call/begun", { method: "POST", body: "{}" })</script>`;
/** The first start of an engine reads all of it from the disk. */
const START_MS = 60_000;
const DRAWN_MS = 30_000;
const END_MS = 20_000;
/** What it started ends a moment after it. */
const LEAVES_MS = 5000;

interface Word {
    readonly say: string;
    readonly ask?: number;
    readonly about?: string;
    readonly command?: string;
    readonly page?: number;
    readonly loading?: boolean;
    readonly chromium?: string;
}

interface Answer {
    readonly id?: number;
    readonly result?: {
        readonly result?: { readonly value?: unknown };
        readonly exceptionDetails?: { readonly exception?: { readonly description?: string } };
    };
    readonly error?: { readonly message: string };
}

/** Ends `processes` and waits until they are gone, for until then they write to their folder. One that ended meanwhile is no matter. */
const kill = (processes: readonly number[]): void => {
    spawnSync("kill", ["-9", ...processes.map(String)]);
    const nothing = new Int32Array(new SharedArrayBuffer(4));
    for (const late = performance.now() + LEAVES_MS; processes.some(isRunning) && performance.now() < late;) {
        // This runs as the program exits too, where nothing can be awaited.
        Atomics.wait(nothing, 0, 0, 20);
    }
};

export class Browser {
    /** Which Chromium it is, by its own word, once it is up. */
    chromium = "";
    private readonly screen: Screen;
    private readonly home: string;
    private readonly program: ChildProcess;
    private readonly wire: Duplex;
    private readonly ended: Promise<unknown>;
    private readonly gone: Promise<never>;
    private readonly answers = new Map<number, (answer: Answer) => void>();
    private readonly waits = new Set<(word: Word) => void>();
    /** What still runs of it, once it was told to end. */
    private left: readonly number[] = [];
    private readonly stop = (): void => kill([...this.left, ...this.processes()]);
    private next = 1;
    private readonly began: number;

    /** `folder` is where its profile is made. */
    constructor(side: Side, screen: Screen, folder: string) {
        this.screen = screen;
        this.home = mkdtempSync(join(folder, "home-"));
        const run = join(this.home, "run");
        mkdirSync(run, { mode: 0o700 });
        const as = isRoot ? ["setpriv", `--reuid=${NOBODY}`, `--regid=${NOBODY}`, "--clear-groups"] : [];
        if (isRoot) {
            chownSync(this.home, NOBODY, NOBODY);
            chownSync(run, NOBODY, NOBODY);
        }
        const args = [
            "--wire=3",
            `--home=${join(this.home, "profile")}`,
            "--name=intentic-browser",
            "--disable-gpu",
            "--disable-dev-shm-usage",
            // Nothing is asked of the network: what comes from there takes another time in each run, Google's decoder of protected
            // video for one, which a new profile fetches as it starts.
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE *.localhost",
            ...side.switches,
        ];
        const [command = side.program, ...rest] = [...as, side.program, ...args];
        const log = openSync(join(this.home, "log"), "a");
        this.began = performance.now();
        this.program = spawn(command, rest, {
            stdio: ["ignore", log, log, "pipe"],
            // Ctrl+C is for this program, which then ends all of it. It would end the first of its processes alone.
            detached: true,
            env: {
                PATH: process.env["PATH"],
                HOME: this.home,
                // What the processes share goes here too (`--disable-dev-shm-usage`).
                TMPDIR: this.home,
                XDG_RUNTIME_DIR: run,
                LANG: "en_US.UTF-8",
                LD_LIBRARY_PATH: side.engine,
                ...screen.env,
            },
        });
        closeSync(log);
        // Before the folder goes, which it would still write to (compare.ts).
        process.prependOnceListener("exit", this.stop);
        this.ended = new Promise((done) => {
            this.program.once("exit", done);
            this.program.once("error", done);
        });
        this.gone = this.ended.then(() => {
            throw new Error(`the browser ended by itself: ${readFileSync(join(this.home, "log"), "utf8").slice(-2000)}`);
        });
        // It ends when it is told to, too, and then nobody waits for anything of it.
        this.gone.catch(() => {});
        this.wire = this.program.stdio[3] as Duplex;
        this.wire.on("error", () => {});
        const frames = new Frames();
        this.wire.on("data", (more: Buffer) => {
            for (const { line, bytes } of frames.take(more)) {
                this.hear(JSON.parse(line) as Word, bytes);
            }
        });
    }

    private hear(word: Word, bytes: Buffer): void {
        if (word.say === "protocol") {
            const answer = JSON.parse(bytes.toString()) as Answer;
            this.answers.get(answer.id ?? 0)?.(answer);
            return;
        }
        if (word.say === "up") {
            this.chromium = word.chromium ?? "";
        } else if (word.about === "asset") {
            this.say({ do: "answer", ask: word.ask, status: 200, mime: "text/html" }, STRIP_PAGE);
        } else if (word.about === "call") {
            this.say({ do: "answer", ask: word.ask, status: 200, mime: "application/json" }, "null");
        } else if (word.say === "ask") {
            this.say({ do: "answer", ask: word.ask, yes: true });
        }
        for (const wait of this.waits) {
            wait(word);
        }
    }

    private say(order: object, bytes = ""): void {
        this.wire.write(framed(order, bytes));
    }

    /** What `done` ends with, or why it does not: it took longer than `within`, or the browser is gone. */
    private async orLate<T>(what: string, within: number, done: Promise<T>): Promise<T> {
        const { promise: late, reject } = Promise.withResolvers<never>();
        const timer = setTimeout(() => reject(new Error(`waited ${within / 1000} s for ${what}`)), within);
        try {
            return await Promise.race([done, late, this.gone]);
        } finally {
            clearTimeout(timer);
        }
    }

    private hears(is: (word: Word) => boolean): Promise<Word> {
        return new Promise((done) => {
            const wait = (word: Word): void => {
                if (is(word)) {
                    this.waits.delete(wait);
                    done(word);
                }
            };
            this.waits.add(wait);
        });
    }

    /** Its window with `url` in it: the milliseconds from the program's start until the page is on the screen. */
    async begin(url: string, colour: string): Promise<number> {
        const strip = this.hears(({ command }) => command === "begun");
        this.say({
            do: "open",
            window: WINDOW,
            url: "tauri://localhost/files/browser",
            title: "Speed",
            area: AREA,
            maximized: false,
            ground: 0xff202020,
        });
        this.say({ do: "show", window: WINDOW, quiet: false });
        await this.orLate("its strip", START_MS, strip);
        this.open(1, url);
        this.show(1);
        return (await this.orLate("its first page", START_MS, this.drawn(colour, START_MS))) - this.began;
    }

    private open(page: number, url: string): void {
        this.say({ do: "page", window: WINDOW, page, profile: "web", ground: 0xffffffff });
        this.say({ do: "go", page, url });
    }

    private show(page: number): void {
        this.say({ do: "lay", window: WINDOW, panes: [{ page, seen: true, place: PLACE, over: false }], keep: [], cuts: [] });
    }

    private drawn(colour: string, within: number): Promise<number> {
        return this.screen.until(colour, LOOKED_AT.x, LOOKED_AT.y, within);
    }

    /** `url` in a new tab: the milliseconds until it is on the screen. */
    async tab(page: number, url: string, colour: string): Promise<number> {
        const from = performance.now();
        this.open(page, url);
        this.show(page);
        return (await this.orLate(`tab ${page}`, DRAWN_MS, this.drawn(colour, DRAWN_MS))) - from;
    }

    /** The tab `page`, which is there: the milliseconds until it is on the screen. */
    async turnTo(page: number, colour: string): Promise<number> {
        const from = performance.now();
        this.show(page);
        return (await this.orLate(`tab ${page} again`, DRAWN_MS, this.drawn(colour, DRAWN_MS))) - from;
    }

    /** Sends the page to `url` and waits for all of it. */
    async go(page: number, url: string): Promise<void> {
        const isIn = this.hears((word) => word.say === "loading" && word.page === page && word.loading === false);
        this.say({ do: "go", page, url });
        await this.orLate(url, DRAWN_MS, isIn);
    }

    /** What `expression` comes to in the page, which is asked once and then left alone. */
    async run(page: number, expression: string, within: number): Promise<unknown> {
        const id = this.next++;
        const { promise, resolve } = Promise.withResolvers<Answer>();
        this.answers.set(id, resolve);
        const params = { expression, awaitPromise: true, returnByValue: true };
        this.say({ do: "protocol", page }, JSON.stringify({ id, method: "Runtime.evaluate", params }));
        const { result, error } = await this.orLate(`page ${page}`, within, promise);
        const wrong = error?.message ?? result?.exceptionDetails?.exception?.description;
        if (wrong !== undefined) {
            throw new Error(wrong);
        }
        return result?.result?.value;
    }

    processes(): readonly number[] {
        return this.program.pid === undefined ? [] : family(this.program.pid);
    }

    /** Ends it, waits until nothing of it runs, for the next one is timed, and takes its profile away. */
    async end(): Promise<void> {
        this.left = this.processes();
        this.say({ do: "quit" });
        await Promise.race([this.ended, pause(END_MS)]);
        for (const late = performance.now() + LEAVES_MS; ; await pause(50)) {
            this.left = this.left.filter(isRunning);
            if (this.left.length === 0) {
                break;
            }
            if (performance.now() > late) {
                this.stop();
            }
        }
        process.off("exit", this.stop);
        rmSync(this.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}
