import { parseJsonWith } from "@intentic/base/json";
import type { z } from "zod";

// What `ic … --json` and docker's `--format` print, read off everything one run said: a line of JSON each, among whatever
// was said around them (a note, a progress line, clap's usage from an ic that does not know the verb). Parsed, never trusted.

/** Every line of `output` that reads as `schema`, in the order printed. Pure. */
export const jsonLines = <T>(output: string, schema: z.ZodType<T>): T[] =>
    output
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.startsWith("{") || line.startsWith("["))
        .map((line) => parseJsonWith(line, schema))
        .filter((answer) => answer !== undefined);

/** The last of them; undefined for a run that answered nothing of that shape. Pure. */
export const lastJsonLine = <T>(output: string, schema: z.ZodType<T>): T | undefined => jsonLines(output, schema).at(-1);
