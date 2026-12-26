import { join } from "node:path";
import { targetedRun } from "@intentic/constants/heavy-rules";
import { z } from "zod";
import { present } from "../../../opt.js";
import { defineDocument } from "../../../store/evolution/documents.js";
import { openDocument } from "../../../store/open-document.js";
import { createPeakWatch } from "./peak-watch.js";
import { watchUnqueuedPeaks } from "./unqueued-peaks.js";

/* WHAT EACH HEAVY COMMAND TOOK AT ITS PEAK, the last few times it ran in this sandbox (2026-11-22, the shinobi-society
   audit). The memory gate prices the next run of the same command at that, with a margin (@intentic/constants
   memory-room `learnedCostBytes`), so no guess by name outlives a measurement: `cargo test -p integra-render` was priced
   at 512 MiB and peaked at 7 to 13.5 GB. A command never measured is priced by its rule's others (`familyCostBytes`).

   A command is the key memory-room sends (@intentic/constants heavy/command-peaks.mjs `commandSignature`: the rule, the
   repository and folder, the program and what decides its size). Each keeps its last SAMPLES_KEPT peaks from the last
   two weeks, and is priced by the largest: a command made lighter stops being priced by its old peak within two weeks or
   five runs. Kept on /history, at most MAX_COMMANDS commands, the one run longest ago going first. Measured by
   peak-watch.ts from the admission memory-room asked for until the command exits. (2026-11-25) An agent's whole line that
   grew heavy outside the queue is kept here too, under the rule `learned` (unqueued-peaks.ts), and queues its next run.

   WHAT IT TOOK ON A RUNNER is kept beside (offload.routes.ts records it: its memory, its time and the disk its tree grew
   to), under the same key. The fleet places the next run by both (runners/fleet-advice.ts `placeCommand`): a line that
   held 14 GiB, here or there, is never sent to a machine with 8 free, one that finished in seconds stays here while this
   sandbox is merely busy, since a snapshot and a round trip would cost more than the wait, and the disk goes with the run,
   so a runner without room for a tree that size makes none (runners/offload/offload-trees.ts). The gate here reads only
   the runs here: a runner sizes a build's jobs to its own memory, and the gate starts nothing measured to need more than
   is free. Offloaded commands are few beside the queued ones, so each kind has MAX_COMMANDS of its own. */

const MIB = 1024 ** 2;
const SAMPLES_KEPT = 5;
const SAMPLE_MAX_AGE_MS = 14 * 24 * 60 * 60_000;
const MAX_COMMANDS = 300;

const SampleSchema = z.object({ mib: z.number().int().nonnegative(), at: z.number().int().nonnegative() });
// One run on a runner, each figure absent where the runner could not measure it.
const AwaySampleSchema = z.object({
    at: z.number().int().nonnegative(),
    mib: z.number().int().nonnegative().optional(),
    ms: z.number().int().nonnegative().optional(),
    treeMib: z.number().int().nonnegative().optional(),
});
const CommandSchema = z.object({ key: z.string().min(1), command: z.string(), samples: z.array(SampleSchema), away: z.array(AwaySampleSchema).default([]) });
const FileSchema = z.object({ commands: z.array(CommandSchema).default([]) });
type Command = z.infer<typeof CommandSchema>;

export const commandPeaksDocument = defineDocument({
    root: "history",
    path: "command-peaks.json",
    portability: "carry",
    schema: FileSchema,
});

interface LearnedPeak {
    // The words the command is named by, as the wait line quotes them.
    readonly command: string;
    // The largest of its recent peaks, and how many recent runs that is of.
    readonly peakBytes: number;
    readonly runs: number;
}

// What a runner measured of one run (RunnerCommand's exit frame).
export interface AwayRun {
    readonly peakMemoryMb?: number | undefined;
    readonly durationMs?: number | undefined;
    readonly treeDiskMb?: number | undefined;
}

// What the next run is placed by: memory and disk by the worst of its recent runs, time by their average.
export interface ExpectedRun {
    readonly peakMemoryMb?: number;
    readonly durationMs?: number;
    readonly diskMb?: number;
}

export interface PeakRecords {
    // What the command `key` names took at its peak lately; undefined for one not measured in two weeks.
    readonly learned: (key: string) => Promise<LearnedPeak | undefined>;
    // The largest recent peak of each other command its rule queued here, those aimed at named files apart from the rest
    // (heavy-rules `targetedRun`): what a command not measured yet is priced by.
    readonly family: (key: string) => Promise<readonly number[]>;
    readonly record: (key: string, command: string, peakBytes: number) => Promise<void>;
    // The same of its runs on a runner, and what every recent run, there or here, says to expect of the next.
    readonly recordAway: (key: string, command: string, run: AwayRun) => Promise<void>;
    readonly expected: (key: string) => Promise<ExpectedRun | undefined>;
}

const recent = <Sample extends { readonly at: number }>(samples: readonly Sample[], now: number): Sample[] =>
    samples.filter((sample) => now - sample.at <= SAMPLE_MAX_AGE_MS).slice(-SAMPLES_KEPT);
const recentOf = (command: Command, now: number): Command => ({ ...command, samples: recent(command.samples, now), away: recent(command.away, now) });
const latest = ({ samples, away }: Command): number => Math.max(0, ...[...samples, ...away].map((sample) => sample.at));

// The commands with one more run of `key`, last run first, without those nobody ran lately.
const withRun = (commands: readonly Command[], key: string, command: string, now: number, run: Partial<Pick<Command, "samples" | "away">>): Command[] => {
    const previous = commands.find((entry) => entry.key === key);
    const next: Command = { key, command, samples: [...(previous?.samples ?? []), ...(run.samples ?? [])], away: [...(previous?.away ?? []), ...(run.away ?? [])] };
    const all = [next, ...commands.filter((entry) => entry.key !== key)]
        .map((entry) => recentOf(entry, now))
        .filter((entry) => entry.samples.length + entry.away.length > 0)
        .toSorted((left, right) => latest(right) - latest(left));
    return [...all.filter((entry) => entry.away.length > 0).slice(0, MAX_COMMANDS), ...all.filter((entry) => entry.away.length === 0).slice(0, MAX_COMMANDS)];
};

// The rule and the words of a record's key (`<rule> @<repo>/<dir>: <words>`), as far as its kind goes.
const kindOf = (key: string): string => {
    const [, rule = "", words = ""] = /^(.*?) @[^:]*: (.*)$/su.exec(key) ?? [];
    return `${rule} ${String(targetedRun(words))}`;
};

const known = (values: readonly (number | undefined)[]): number[] => values.filter((value) => value !== undefined);

export const fileCommandPeaks = (historyRoot: string, now: () => number = Date.now): PeakRecords => {
    // Unreadable peaks are relearned in a run each; the document layer keeps the old file before replacing it.
    const file = openDocument(commandPeaksDocument, join(historyRoot, commandPeaksDocument.path), { fallback: () => ({ commands: [] }) });
    return {
        learned: async (key) => {
            const found = (await file.read()).commands.find((entry) => entry.key === key);
            const samples = recent(found?.samples ?? [], now());
            return found === undefined || samples.length === 0
                ? undefined
                : { command: found.command, peakBytes: Math.max(...samples.map((sample) => sample.mib)) * MIB, runs: samples.length };
        },
        family: async (key) => {
            const kind = kindOf(key);
            return (await file.read()).commands
                .filter((entry) => entry.key !== key && kindOf(entry.key) === kind)
                .flatMap((entry) => {
                    const samples = recent(entry.samples, now());
                    return samples.length === 0 ? [] : [Math.max(...samples.map((sample) => sample.mib)) * MIB];
                });
        },
        record: async (key, command, peakBytes) => {
            const at = now();
            const samples = [{ mib: Math.max(1, Math.round(peakBytes / MIB)), at }];
            await file.update((current) => ({ commands: withRun(current.commands, key, command, at, { samples }) }));
        },
        recordAway: async (key, command, run) => {
            const at = now();
            const away = [{ at, ...present({ mib: run.peakMemoryMb, ms: run.durationMs, treeMib: run.treeDiskMb }) }];
            await file.update((current) => ({ commands: withRun(current.commands, key, command, at, { away }) }));
        },
        expected: async (key) => {
            const found = (await file.read()).commands.find((entry) => entry.key === key);
            if (found === undefined) {
                return undefined;
            }
            const { samples, away } = recentOf(found, now());
            const peaks = known([...samples, ...away].map((sample) => sample.mib));
            const times = known(away.map((sample) => sample.ms));
            const trees = known(away.map((sample) => sample.treeMib));
            return present({
                peakMemoryMb: peaks.length === 0 ? undefined : Math.max(...peaks),
                durationMs: times.length === 0 ? undefined : Math.round(times.reduce((sum, ms) => sum + ms, 0) / times.length),
                diskMb: trees.length === 0 ? undefined : Math.max(...trees),
            });
        },
    };
};

/**
 * The learned peaks and their measurement, as the room socket takes them (workload/room-socket.ts CommandPeaks), with
 * the watch on agent lines that grow heavy outside the queue (unqueued-peaks.ts), which records beside them; `stop`, as
 * the socket closes, ends both.
 */
export const commandPeaks = (historyRoot: string): PeakRecords & ReturnType<typeof createPeakWatch> => {
    const records = fileCommandPeaks(historyRoot);
    const queued = createPeakWatch({ record: records.record });
    const unqueued = watchUnqueuedPeaks({ record: records.record });
    return {
        ...queued,
        ...records,
        stop: () => {
            queued.stop();
            unqueued.stop();
        },
    };
};
