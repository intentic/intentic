import type { ClockTime, NightHours } from "@intentic/sandbox-contract/schemas/night-hours";
import { formatClock } from "@intentic/ui/format";

// A NIGHT'S HOURS IN WORDS, for the places that say them without editing them (the Agents board moon's hover card).
// The hours are wall-clock times on the sandbox's clock, so they go through the house clock (`formatClock`, the same
// spelling as the moon's "until 07:00") without being moved to another zone: a date built on the reader's clock reads
// back the same digits.

/** A stored time of day, `HH:MM`, as the house clock spells it. */
const clockLabel = (time: ClockTime): string => formatClock(new Date(2000, 0, 1, Number(time.slice(0, 2)), Number(time.slice(3, 5))).getTime());

/** A night window as one span: "23:00–07:00". */
export const nightSpanLabel = (hours: Pick<NightHours, `from` | `to`>): string => `${clockLabel(hours.from)}–${clockLabel(hours.to)}`;
