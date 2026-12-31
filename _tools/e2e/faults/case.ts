import {
    Box,
    type BoxOptions,
    type Check,
    type Found,
    gapsIn,
    isBackendHost,
    type RunningProcess,
    sameProcess,
    type Sample,
} from "@intentic/testing/sandbox-box";
import type { RebuiltPart } from "./parts.js";

// One fault: what it breaks, what has to go on regardless, and how to find out. A case makes its own sandboxes, breaks one
// thing in them and says what else stopped. Something it could not set up is thrown (an ordinary Error), never a check that
// does not hold: a case that only failed to break anything must not read as one that fails as stated.

export interface Bench {
    readonly image: string;
    readonly run: string;
    /** What every sandbox of this run is handed, the rebuilt parts it switches on among it. */
    readonly env: Readonly<Record<string, string>>;
}

export interface FaultCase {
    readonly name: string;
    /** What is broken, as the middle of a sentence: "one extension's backend loops forever". */
    readonly breaks: string;
    readonly checks: Readonly<Record<string, Check<RebuiltPart>>>;
    /** Measures how long something takes, so nothing else runs beside it. */
    readonly alone?: true;
    readonly run: (bench: Bench) => Promise<Readonly<Record<string, Found>>>;
}

/** Ties what `run` finds to the checks the case declares, so neither can name one the other lacks. */
export const faultCase = <Name extends string>(
    definition: Omit<FaultCase, "checks" | "run"> & {
        readonly checks: Readonly<Record<Name, Check<RebuiltPart>>>;
        readonly run: (bench: Bench) => Promise<Readonly<Record<NoInfer<Name>, Found>>>;
    },
): FaultCase => definition;

const optionsOf = (bench: Bench, name: string, more: Partial<BoxOptions>): BoxOptions => ({
    ...more,
    image: bench.image,
    run: bench.run,
    name,
    env: { ...bench.env, ...more.env },
});

export const createBox = (bench: Bench, name: string, more: Partial<BoxOptions> = {}): Promise<Box> => Box.create(optionsOf(bench, name, more));
export const readyBox = (bench: Bench, name: string, more: Partial<BoxOptions> = {}): Promise<Box> => Box.ready(optionsOf(bench, name, more));

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export const answered = (sample: Sample): boolean => sample.status === 200;

const STALLED_MS = 5_000;
/** How long a route is watched at the least, so that one which stopped for good reads as stalled. */
export const WATCHED_MS = 8_000;

/** Whether a watched route went on answering through a fault. A slow answer or two may be the machine's; seconds of none are not. */
export const wentOn = (samples: readonly Sample[]): Found => {
    const { down, longestMs } = gapsIn(samples, answered);
    return { held: longestMs <= STALLED_MS, saw: down === 0 ? "every ask answered" : `silent for ${seconds(longestMs)} at most` };
};

/** A program of the owner's in a terminal of theirs, on the sandbox's own tmux server: a web server on `port`. */
export const ownersServer = async (box: Box, port: number): Promise<{ readonly url: string }> => {
    const program = `require("http").createServer((asked, answer) => answer.end("up")).listen(${String(port)})`;
    await box.hand.write("/faults/server.cjs", program);
    await box.exec("tmux new-session -d -s owners-server 'node /faults/server.cjs'");
    const url = `http://127.0.0.1:${String(port)}/`;
    for (let tries = 0; tries < 50; tries += 1) {
        if ((await box.hand.ask({ url })).status === 200) {
            return { url };
        }
        await sleep(100);
    }
    throw new Error("the web server in the owner's terminal never answered");
};

/**
 * Puts the shell that runs it, and all it starts, where the sandbox counts agents' commands: a half of the workload's
 * cgroup, or the whole of it in an image from before it had halves (docker-entrypoint.sh).
 */
export const AMONG_AGENTS = "d=/sys/fs/cgroup/workload; [ -d $d/agents ] && d=$d/agents; echo $$ > $d/cgroup.procs";

/** What the owner reads in Activity of `type`, once there is an entry of it; undefined when none came. */
export const toldOwner = async (box: Box, type: string, withinMs = 10_000): Promise<string | undefined> => {
    for (const from = Date.now(); Date.now() - from < withinMs; await sleep(500)) {
        const { events } = await box.hand.json<{ readonly events: readonly { readonly type?: string; readonly content?: string }[] }>({
            path: "/activity?limit=50",
        });
        const told = events.find((event) => event.type === type);
        if (told !== undefined) {
            return told.content ?? "";
        }
    }
    return undefined;
};

const FILE = "faults.txt";
/** A read of the owner's, over the route the editor and a download use. */
export const FILE_READ = `/workspace/raw?path=${FILE}`;

/** The file that is read, and one answered read of it, so that whoever serves files knows this caller. */
export const readableFile = async (box: Box): Promise<void> => {
    await box.hand.write(`/work/${FILE}`, "still here\n");
    const { status, body } = await box.hand.ask({ path: FILE_READ });
    if (status !== 200 || body !== "still here\n") {
        throw new Error(`a healthy sandbox did not hand back the file it holds: ${String(status)} ${body.slice(0, 200)}`);
    }
};

/**
 * One of the image's own extensions, asked at a path it does not have: its backend says 404 itself while it runs, and the
 * daemon says 503 for it while it does not.
 */
export const AN_EXTENSION = "/x/intentic.pipelines/x";

const extensionsUp = async (box: Box): Promise<void> => {
    for (let tries = 0; tries < 240; tries += 1) {
        if ((await box.hand.ask({ path: AN_EXTENSION })).status === 404) {
            return;
        }
        await sleep(250);
    }
    throw new Error("the image's own extensions never came up, before anything was broken");
};

const AT_REST_MS = 5_000;

/**
 * What runs in a sandbox that has come to rest. The start goes on after ready: the daemon runs git here and there, and may
 * replace the extensions' process while it learns what they are. So: what was there 5 s ago too, once that process was.
 */
export const atRest = async (box: Box): Promise<readonly RunningProcess[]> => {
    await extensionsUp(box);
    let before = await box.hand.processes();
    for (let tries = 0; tries < 12; tries += 1) {
        await sleep(AT_REST_MS);
        const now = await box.hand.processes();
        const stayed = now.filter((one) => before.some((other) => sameProcess(one, other)));
        if (stayed.some(isBackendHost)) {
            return stayed;
        }
        before = now;
    }
    throw new Error("the extensions' process was replaced again and again, before anything was broken");
};

/** Those of `before` that are not running any more, by the program they were. */
export const goneFrom = async (box: Box, before: readonly RunningProcess[]): Promise<readonly RunningProcess[]> => {
    const now = await box.hand.processes();
    return before.filter((one) => !now.some((other) => sameProcess(one, other)));
};
