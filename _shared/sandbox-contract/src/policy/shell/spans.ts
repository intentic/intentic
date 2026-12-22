import type { CommandSpan } from "../command-classes.js";

// How the classifier's tables read a command: every match of a pattern as a span, and where one simple command ends.

// The `g` twin of a table's patterns, built once: the tables stay flag-free since a surviving lastIndex is how a shared
// regex starts skipping matches, and `test` (the verdict path) wants that. matchAll demands `g`.
export const globally = (patterns: readonly RegExp[]): readonly RegExp[] => patterns.map((pattern) => new RegExp(pattern.source, `${pattern.flags}g`));

// Every occurrence of every pattern, as spans over `command`. The whole match, not a capture group: a pattern spans the
// consequence (`git push … --force`), and a group would leave the verb it belongs to unmarked.
export const spansOf = (patterns: readonly RegExp[], command: string): CommandSpan[] =>
    patterns.flatMap((pattern) => [...command.matchAll(pattern)].map((match) => ({ start: match.index, end: match.index + match[0].length })));

// A shell expansion: its value, and so the host it names, exists only when the command runs.
export const DYNAMIC = /[$`][^\s'"]*/;

// One simple command: everything up to the first list or pipeline operator outside quotes. An unterminated quote runs
// to the end, as a shell waiting for more input would read it. Each alternative opens on a different character, so
// the walk is linear.
const SEGMENT = /^(?:[^|;&\n'"`\\]|\\[\s\S]|'[^']*(?:'|$)|"(?:[^"\\]|\\[\s\S])*(?:"|$)|`[^`]*(?:`|$))*/;
export const segmentEnd = (command: string, from: number): number => from + (SEGMENT.exec(command.slice(from))?.[0].length ?? 0);
