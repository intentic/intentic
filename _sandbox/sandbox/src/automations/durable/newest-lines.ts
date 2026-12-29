import { ListenerMessageSchema } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { jsonOf } from "@intentic/sandbox-contract/schemas/device-backups";
import { z } from "zod";
import { opt } from "../../opt.js";

/* WHAT A WAKE IS HANDED OF MORE MESSAGES THAN FIT ONE. Messages that waited behind a running turn in a busy chat are joined
   into one payload, one JSON event a line, and past its cap the newest are kept: the oldest go whole, never cut mid-event.
   Keeping the newest is deliberate. Saying nothing of the rest was not: they left the inbox with the batch, and neither
   the log nor the agent ever learned that anything was missing (2026-12-29). So how many were left out, and when the
   first and the last of them were written, stands on the oldest event that was kept, which stays an event like the others
   to whoever reads the payload line by line (a guard, the blocks). */

const LeftOutSchema = z.object({
    count: z.number().int().positive(),
    // As their source stamped them; absent where none left out carried a time that reads.
    first: z.string().optional(),
    last: z.string().optional(),
});
export type LeftOut = z.infer<typeof LeftOutSchema>;

const LEFT_OUT = "earlierMessagesLeftOut";
const MarkedLineSchema = z.object({ [LEFT_OUT]: LeftOutSchema });

// The room kept for saying it: a count, and two times as sources write them, none let past its share.
const LEFT_OUT_ROOM = 200;
const TIME_MAX = 40;

// What was said of a line already kept once, when the messages before it were left out.
const markOn = (line: string): LeftOut | undefined => jsonOf(line, MarkedLineSchema)?.[LEFT_OUT];

// These lines as left out, together with those an earlier joining had left out before them.
const leftOutOf = (gone: readonly string[]): LeftOut => {
    const marks = gone.flatMap((line) => markOn(line) ?? []);
    const times = gone.flatMap((line) => jsonOf(line, ListenerMessageSchema)?.timestamp.slice(0, TIME_MAX) ?? []);
    return {
        count: gone.length + marks.reduce((total, mark) => total + mark.count, 0),
        ...opt("first", marks[0]?.first ?? times[0]),
        ...opt("last", times.at(-1) ?? marks.at(-1)?.last),
    };
};

// First on the line, so it is there even where the event itself is too long and loses its end. A line that is no JSON
// object has nowhere to carry it.
const marked = (line: string, left: LeftOut): string => (line.startsWith("{") && line !== "{}" ? `{${JSON.stringify(LEFT_OUT)}:${JSON.stringify(left)},${line.slice(1)}` : line);

// Where the newest lines that fit `max` together begin.
const newestFrom = (lines: readonly string[], max: number): number => {
    let from = lines.length;
    for (let total = 0; from > 0 && total + (lines[from - 1] as string).length + 1 <= max; from -= 1) {
        total += (lines[from - 1] as string).length + 1;
    }
    return from;
};

/** The newest of these lines that fit `max` characters, joined, and what was left out before them, if anything was. */
export const newestWithin = (lines: readonly string[], max: number): { readonly payload: string; readonly leftOut?: LeftOut } => {
    if (newestFrom(lines, max) === 0) {
        return { payload: lines.join("\n") };
    }
    // A newest line too long by itself is still handed over, cut at its end.
    const from = Math.min(newestFrom(lines, max - LEFT_OUT_ROOM), lines.length - 1);
    const [oldest = "", ...rest] = lines.slice(from);
    if (from === 0) {
        return { payload: oldest.slice(0, max) };
    }
    const leftOut = leftOutOf(lines.slice(0, from));
    return { payload: [marked(oldest, leftOut), ...rest].join("\n").slice(0, max), leftOut };
};
