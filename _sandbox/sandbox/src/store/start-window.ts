import { z } from "zod";
import { defineDocument } from "./evolution/documents.js";
import { openDocument } from "./open-document.js";

// THE CEILINGS ON WHAT NOBODY HERE ASKED FOR, kept on disk. By the hour, how many turns a conversation's `agents message`
// started elsewhere (conversations/recall/fleet-message.ts) and how many a link's tasks started here (links/link-tasks.ts).
// By the UTC day, how many calls each public door let through (automations/fire/door-admission.ts), counted rather than stamped
// since a door may take a hundred thousand. Held in memory, each daemon start handed out a fresh hour or day, so two agents
// messaging each other got a new budget per boot, a restart gave strangers a new day of paid wakes, and a crash loop was
// never capped at all. One is booked by rewriting a small file, nothing beside what it lets start, and what is refused
// writes nothing. The per-minute windows on public doors stay in memory (rate-window.ts): forgetting a minute costs less
// than a write per request.

const HOUR_MS = 3_600_000;

// When each scope started a turn, by scope key (`peer:<sender>`, `link:<id>`), only the stamps still inside the window.
const StartsSchema = z.object({ starts: z.record(z.string(), z.array(z.number())) });
type Starts = z.infer<typeof StartsSchema>;

export const turnStartsDocument = defineDocument({
    root: "history",
    path: "turn-starts.json",
    // The last hour's turns `agents message` and each link started, so a restart does
    // not reopen their hourly ceilings; a moved sandbox starts its hour afresh.
    portability: "derived",
    schema: StartsSchema,
});

// The day being counted, and what each door let through in it. A new day starts the counts over, so the file holds one.
const DoorDaySchema = z.object({ day: z.number(), counts: z.record(z.string(), z.number()) });
type DoorDay = z.infer<typeof DoorDaySchema>;

export const doorDaysDocument = defineDocument({
    root: "history",
    path: "door-days.json",
    // Today's count for each public door, so a restart does not reopen its daily ceiling; a moved sandbox starts its day afresh.
    portability: "derived",
    schema: DoorDaySchema,
});

export interface StartWindow {
    // Books one start against `key` when fewer than `max` fell inside the window; false, and nothing booked, when it is
    // full. Check and book are one write, so two starts at once cannot both slip under the ceiling.
    readonly spend: (key: string, max: number, now: number) => Promise<boolean>;
}

// Every scope's stamps still inside the window; a scope left with none is dropped, so the file stays the size of the hour.
const inWindow = (starts: Starts["starts"], now: number, windowMs: number): Starts["starts"] =>
    Object.fromEntries(
        Object.entries(starts)
            .map(([key, stamps]) => [key, stamps.filter((at) => now - at < windowMs)] as const)
            .filter(([, recent]) => recent.length > 0),
    );

export const fileStartWindow = (path: string, windowMs: number = HOUR_MS): StartWindow => {
    const file = openDocument<typeof turnStartsDocument, Starts>(turnStartsDocument, path, { fallback: () => ({ starts: {} }) });
    return {
        spend: async (key, max, now) => {
            let spent = false;
            await file.update((stored) => {
                const starts = inWindow(stored.starts, now, windowMs);
                const recent = starts[key] ?? [];
                spent = recent.length < max;
                return { starts: spent ? { ...starts, [key]: [...recent, now] } : starts };
            });
            return spent;
        },
    };
};

const dayOf = (now: number): number => Math.floor(now / 86_400_000);

/** The same, by the UTC day. */
export const fileDayWindow = (path: string): StartWindow => {
    const file = openDocument<typeof doorDaysDocument, DoorDay>(doorDaysDocument, path, { fallback: () => ({ day: 0, counts: {} }) });
    return {
        spend: async (key, max, now) => {
            const day = dayOf(now);
            let spent = false;
            await file.update((stored) => {
                const counts = stored.day === day ? stored.counts : {};
                const count = counts[key] ?? 0;
                spent = count < max;
                return spent ? { day, counts: { ...counts, [key]: count + 1 } } : stored;
            });
            return spent;
        },
    };
};
