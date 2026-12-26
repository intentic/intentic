import { isAbsolute, resolve } from "node:path";

// What a check can say, and how the checker's stdout becomes it.
// Three states per file: diagnostics (a verdict), absence from both lists (checked and clean, also a verdict), and an
// `unavailable` entry (nothing was checked, so nothing should be relayed as if it had been).

export interface Diagnostic {
    readonly file: string;
    readonly line: number;
    readonly column: number;
    readonly category: string;
    readonly code: number;
    readonly message: string;
}

// One file the checker wouldn't vouch for, and why: its project's config or type foundations failed to load, so any
// diagnostics would be artifacts, not facts about code.
export interface Unavailable {
    readonly file: string;
    readonly reason: string;
}

export interface DiagReport {
    // In the files asked about.
    readonly diagnostics: readonly Diagnostic[];
    // In the other files of their projects, where a change to an asked file shows as often.
    readonly elsewhere: readonly Diagnostic[];
    readonly unavailable: readonly Unavailable[];
}

// Matches the machine format (`--pretty false`): `path(line,col): category TScode: message`.
const DIAGNOSTIC_LINE = /^(.+)\((\d+),(\d+)\): (error|warning|suggestion|message) TS(\d+): (.*)$/;
// Matches a config-level fault, which prints with no location.
const FILELESS_LINE = /^(error|warning) TS(\d+): (.*)$/;

export interface CheckerOutput {
    readonly diagnostics: readonly Diagnostic[];
    // The files the program is made of (`--listFiles`), absolute; the checker's own library files are not among them.
    readonly files: ReadonlySet<string>;
}

// Parses the checker's stdout. Relative paths are relative to its cwd (`baseDir`), so every parsed path is absolute.
export const parseCheckerOutput = (output: string, baseDir: string): CheckerOutput => {
    const diagnostics: Diagnostic[] = [];
    const files = new Set<string>();
    let last: { -readonly [K in keyof Diagnostic]: Diagnostic[K] } | undefined;
    for (const line of output.split("\n")) {
        const located = DIAGNOSTIC_LINE.exec(line);
        const fileless = located === null ? FILELESS_LINE.exec(line) : null;
        if (located !== null) {
            last = {
                file: resolve(baseDir, located[1]!),
                line: Number(located[2]),
                column: Number(located[3]),
                category: located[4]!,
                code: Number(located[5]),
                message: located[6]!,
            };
            diagnostics.push(last);
        } else if (fileless !== null) {
            last = { file: "", line: 0, column: 0, category: fileless[1]!, code: Number(fileless[2]), message: fileless[3]! };
            diagnostics.push(last);
        } else if (last !== undefined && /^\s+\S/u.test(line)) {
            // a continuation of the previous message (indented related-info)
            last.message += `\n${line}`;
        } else if (isAbsolute(line)) {
            files.add(line);
        }
    }
    return { diagnostics, files };
};
