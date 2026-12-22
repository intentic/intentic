import { z } from "zod";

// THE CLOCK of a machine on Intentic OS, one of its own settings (intentic-os.ts): what `ic os clock` prints and is asked,
// held to the same golden (golden/intentic-os.json). The network sets the clock; the zone it is shown in is the owner's.

// `ic os clock status --json` (2026-12-22): the time zone this machine shows its time in, by its tz database name, and
// whether its clock is set from the network now. `ic os clock zones --json`: every zone it knows, in the database's order.
export const IntenticOsClockStatusSchema = z.object({ timezone: z.string(), synced: z.boolean() });
export type IntenticOsClockStatus = z.infer<typeof IntenticOsClockStatusSchema>;
export const IntenticOsTimeZonesSchema = z.object({ zones: z.array(z.string()) });
export type IntenticOsTimeZones = z.infer<typeof IntenticOsTimeZonesSchema>;

// A tz database name (`Europe/Warsaw`, `America/Argentina/Buenos_Aires`, `UTC`, `Etc/GMT+5`), checked before it reaches
// ic's command line as every positional is (intentic-os.ts).
const TIME_ZONE = /^[A-Za-z][A-Za-z0-9_+-]{0,31}(\/[A-Za-z0-9][A-Za-z0-9_+-]{0,31}){0,2}$/;
export const IntenticOsTimeZoneSchema = z.string().regex(TIME_ZONE, "a time zone's name, like Europe/Warsaw");

export const icOsClockStatusArgs = (): string[] => ["os", "clock", "status", "--json"];
export const icOsTimeZonesArgs = (): string[] => ["os", "clock", "zones", "--json"];
export const icOsTimeZoneSetArgs = (zone: string): string[] => ["os", "clock", "set-timezone", IntenticOsTimeZoneSchema.parse(zone)];
