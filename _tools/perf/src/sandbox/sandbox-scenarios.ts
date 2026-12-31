import { Box, type BoxOptions, isBackendHost, slowDiskBox, underSlowSyncs } from "@intentic/testing/sandbox-box";
import type { Reading } from "../baseline.js";

// What a whole sandbox costs, each read off a throwaway container of the image: nobody signed in, no provider or gateway
// connected, an empty workspace.

export type BoxFor = Pick<BoxOptions, "image" | "run" | "env">;

export interface SandboxScenario {
    readonly name: string;
    readonly about: string;
    readonly measure: (box: BoxFor) => Promise<Reading>;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const median = (values: readonly number[]): number => values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)]!;

const slowDisk: SandboxScenario = {
    name: "slow-disk",
    about: "the daemon's main loop while it writes state and every sync takes 300 ms longer",
    measure: async (options) => {
        const { worstPauseMs, longPauses } = await underSlowSyncs(await slowDiskBox({ ...options, name: "slow-disk" }));
        return { "loop.worstPauseMs": worstPauseMs, "loop.pausesPast100Ms": longPauses };
    },
};

// Read every 10 s in two sandboxes (2026-12-31): the sum falls until 40 s after ready, holds within 1% until 120 s, and
// gives up another 5% after that.
const SETTLE_MS = 60_000;
const MEMORY_READS = 5;

const idle: SandboxScenario = {
    name: "idle",
    about: "the memory of every process of an idle sandbox, and of its extensions' backends",
    measure: async (options) => {
        const { hand } = await Box.ready({ ...options, name: "idle" });
        await sleep(SETTLE_MS);
        const reads: { readonly all: number; readonly extensions: number }[] = [];
        for (let read = 0; read < MEMORY_READS; read += 1) {
            const running = await hand.memory();
            const sum = (of: typeof running): number => of.reduce((total, { kb }) => total + kb, 0);
            reads.push({ all: sum(running), extensions: sum(running.filter(isBackendHost)) });
            await sleep(2_000);
        }
        return { "memory.allKb": median(reads.map(({ all }) => all)), "memory.extensionHostKb": median(reads.map(({ extensions }) => extensions)) };
    },
};

// Each in a sandbox of its own: netd waits longer before each next start of a daemon that keeps dying.
const KILLS = 3;
// The extensions' backends come up after ready, and a kill in the middle of that measures both.
const START_OVER_MS = 10_000;
const FILE = "perf.txt";
const FILE_READ = `/workspace/raw?path=${FILE}`;
const READ_EVERY_MS = 50;

// A build's first start samples itself for two minutes (system/resources/loop/boot-profile.ts), which costs that start 140 to
// 200 ms, and until those minutes are over the next start counts as a first one too. A daemon that dies is hardly ever that
// young, so its record says a first start has passed.
const PAST_FIRST_START = `cat > /tmp/past-first-start.mjs <<'EOF'
import { writeFileSync } from "node:fs";
import { buildId } from "/opt/sandbox/dist/version.js";
writeFileSync("/history/logs/boot-profile.json", JSON.stringify({ build: buildId(), stalled: false }));
EOF
node /tmp/past-first-start.mjs`;

const killOnce = async (options: BoxFor, name: string): Promise<{ readonly readyMs: number; readonly gapMs: number }> => {
    const box = await Box.ready({ ...options, name });
    const { hand } = box;
    await hand.write(`/work/${FILE}`, "still here\n");
    await box.exec(PAST_FIRST_START);
    await sleep(START_OVER_MS);
    await hand.watch("file", { path: FILE_READ, timeoutMs: 1_000, everyMs: READ_EVERY_MS });
    await sleep(500);
    const killedAt = await hand.signal((await box.daemon()).pid, "SIGKILL");
    const ready = await box.untilReady({ after: killedAt });
    await sleep(500);
    const reads = (await hand.watched("file")).filter(({ status }) => status === 200).map(({ at, ms }) => at + ms);
    return { readyMs: ready.at - killedAt, gapMs: Math.max(...reads.slice(1).map((at, index) => at - reads[index]!)) };
};

const daemonKill: SandboxScenario = {
    name: "daemon-kill",
    about: `from a kill of the daemon to its next ready, and between the file reads around it, the median of ${String(KILLS)}`,
    measure: async (options) => {
        const kills = [];
        for (let kill = 1; kill <= KILLS; kill += 1) {
            kills.push(await killOnce(options, `daemon-kill-${String(kill)}`));
        }
        return { "daemon.readyMs": median(kills.map(({ readyMs }) => readyMs)), "files.gapMs": median(kills.map(({ gapMs }) => gapMs)) };
    },
};

const GB = 1_000_000_000;
// The first ones also pay for warming the code up, and a busy machine only ever adds to a reading, so the least one counts.
const DOWNLOADS = 4;

const download: SandboxScenario = {
    name: "download",
    about: "the CPU time of the whole sandbox for each GB of one file downloaded through the daemon",
    measure: async (options) => {
        const box = await Box.ready({ ...options, name: "download" });
        // Random, so nothing on the way can shrink it, and read once before so the disk is no part of it.
        await box.exec(`head -c ${String(GB)} /dev/urandom > /work/perf.bin && cat /work/perf.bin > /dev/null`);
        await sleep(20_000);
        const cpuMs = async (): Promise<number> => (await box.hand.processes()).reduce((total, one) => total + one.cpuMs, 0);
        const idleFrom = await cpuMs();
        await sleep(5_000);
        const idlePerMs = ((await cpuMs()) - idleFrom) / 5_000;
        const costs: number[] = [];
        for (let time = 0; time < DOWNLOADS; time += 1) {
            const before = await cpuMs();
            const { status, bytes, ms } = await box.hand.download("/workspace/raw?path=perf.bin");
            if (status !== 200 || bytes !== GB) {
                throw new Error(`the download answered ${String(status)} with ${String(bytes)} of ${String(GB)} bytes`);
            }
            costs.push((await cpuMs()) - before - idlePerMs * ms);
        }
        return { "cpu.msPerGb": Math.round(Math.min(...costs)) };
    },
};

export const SANDBOX_SCENARIOS: readonly SandboxScenario[] = [slowDisk, idle, daemonKill, download];
