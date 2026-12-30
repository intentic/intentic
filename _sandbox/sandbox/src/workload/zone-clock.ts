import type { ClockTime } from "@intentic/sandbox-contract/schemas/when-away";
import { asZone, cronOptions, UTC, type Zone } from "@intentic/sandbox-contract/time/zone";
import { Cron } from "croner";
import type { Services } from "../composition.js";

// The sandbox's own clock, for whatever does something at a time of day.

/**
 * The sandbox's zone of record. UTC when nobody has set one, which is a real answer rather than a guess: a sandbox
 * whose owner has never said where they are has no better information, and every screen that shows a schedule says
 * which clock it is on, so the owner can see the assumption instead of discovering it two hours late.
 */
export const sandboxZone = async (services: Pick<Services, "sandboxSettings">): Promise<Zone> => asZone((await services.sandboxSettings.get()).timezone) ?? UTC;

/** The first moment after `after` a wall clock in `zone` reads `at` (`HH:MM`). */
export const nextDaily = (at: ClockTime, zone: Zone, after: number): number | undefined => {
    const [hour, minute] = at.split(":");
    return new Cron(`${Number(minute)} ${Number(hour)} * * *`, cronOptions(zone)).nextRun(new Date(after))?.getTime();
};
