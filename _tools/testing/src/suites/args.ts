// The words after `suites`, told apart: what is bun's, and which test files to run.

// The bun flags that take the word after them as their value, probed on bun 1.5.0. `--bail`, `--changed`, `--isolate`,
// `--parallel` and `--config` are not among them: they take a value only behind an `=`, so the word after one is a filter.
const TAKES_NEXT_WORD = new Set([
    "-t",
    "--test-name-pattern",
    "--timeout",
    "--rerun-each",
    "--retry",
    "--seed",
    "--max-concurrency",
    "--reporter",
    "--reporter-outfile",
    "--reporter-junit-suites",
    "--coverage-reporter",
    "--coverage-dir",
    "--path-ignore-patterns",
    "--parallel-delay",
    "--files-from",
    "--shard",
    "--timings",
    "--environment",
    "-r",
    "--preload",
    "--require",
    "--import",
    "--conditions",
    "-d",
    "--define",
    "-l",
    "--loader",
    "--drop",
    "--env-file",
    "--cwd",
    "--tsconfig-override",
    "--jsx-runtime",
]);

export interface SuitesArgs {
    // Bun's flags in the order given, each value right after its flag.
    readonly flags: readonly string[];
    readonly filters: readonly string[];
}

/** Splits the words into bun's flags and the path filters. `-t "a name"` is one flag, never a filter called "a name". */
export const splitArgs = (args: readonly string[]): SuitesArgs => {
    const flags: string[] = [];
    const filters: string[] = [];
    for (let at = 0; at < args.length; at += 1) {
        const arg = args[at] as string;
        const value = args[at + 1];
        if (!arg.startsWith("-")) {
            filters.push(arg);
        } else if (TAKES_NEXT_WORD.has(arg) && value !== undefined) {
            flags.push(arg, value);
            at += 1;
        } else if (arg !== "--") {
            flags.push(arg);
        }
    }
    return { flags, filters };
};

/** Whether bun was asked for tests by name, however the flag was spelled. */
export const namesTests = (flags: readonly string[]): boolean => flags.some((flag) => /^(?:-t|--test-name-pattern(?:=|$))/u.test(flag));

// What bun prints, and exits 0 on under `--pass-with-no-tests`, when no test's name matches.
const NO_NAME_MATCHED = /^error: regex ".*" matched 0 tests\./u;

/** Whether a run printed that no test's name matched. */
export const matchedNoName = (lines: readonly string[]): boolean => lines.some((line) => NO_NAME_MATCHED.test(line));
