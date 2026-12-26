// Types for test-digest.mjs: the digest a test run's output ends with, and the run recorded on the way.
import type { RecordedRun, RunLoad } from "./test-outcomes.mjs";
import type { ParsedTest } from "./test-runs.mjs";

export interface DigestOptions {
    readonly command: string;
    // The directory the command started in.
    readonly cwd: string;
    // Where runs are recorded; absent, none is, and no baseline is read.
    readonly dir?: string | undefined;
    // Who ran it (the conversation).
    readonly by?: string | undefined;
    readonly narrowed?: boolean;
    readonly now?: number;
    // Whether the `base` command is installed; read from PATH when absent.
    readonly hasBase?: boolean;
    // The machine's load as the run ended, recorded with it and compared with the baseline's; read when absent.
    readonly load?: RunLoad | undefined;
}

// "" when the command ran no tests, or failed none. A failure is labelled new only where a baseline run passed it;
// one no baseline run included is labelled "not run at main@…".
export const testDigest: (lines: readonly string[], options: DigestOptions) => string;

// Where a folder stands: its checkout, its repository's name, HEAD, the main line and the fork point from it.
export interface TreePlace {
    readonly top: string;
    readonly repo: string;
    readonly sha: string;
    readonly mainRef: string | undefined;
    readonly fork: string | undefined;
}

export const placeOf: (cwd: string) => TreePlace | undefined;

// A test's id across runs: `crate name` for Rust, `file > name` for a JS runner, the runner's own node id otherwise.
export const testId: (test: Pick<ParsedTest, "suite" | "file" | "name">) => string;

// Whether a recorded failure is this test, by id, or by name where either run lost its suite or file.
export const sameTest: (failure: { readonly id: string; readonly name: string }, test: { readonly id: string; readonly name: string }) => boolean;

// The baseline runs that stand for a fork point: its own, else the nearest recorded main commit's within reach.
export interface RecordedBaseline {
    readonly sha: string;
    readonly runs: readonly RecordedRun[];
    readonly ahead: number;
    readonly behind: number;
}

export const baselineFor: (dir: string, top: string, fork: string) => RecordedBaseline | undefined;

export const machineLoad: () => RunLoad | undefined;
// `main@` and the commit's short sha, and how long ago something was: as the digest writes both.
export const mainAt: (sha: string) => string;
export const seenAgo: (ms: number) => string;
