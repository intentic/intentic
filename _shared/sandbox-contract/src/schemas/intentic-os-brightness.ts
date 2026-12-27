import { z } from "zod";

// HOW BRIGHT A LAPTOP'S OWN SCREEN IS, on a machine with Intentic OS (2026-12-27), one of its own settings (intentic-os.ts):
// what `ic os display brightness` prints and is asked, held to the same golden (golden/intentic-os.json).

// 1 is the darkest that can still be seen.
export const IntenticOsBrightnessLevelSchema = z.number().int().min(1).max(100);

// `ic os display brightness --json`: `panel` is the screen's connector (`eDP-1`), both null where no screen has a light this
// machine can set, as on one with screens on a cable only.
export const IntenticOsBrightnessSchema = z.object({
    panel: z.string().nullable(),
    percent: IntenticOsBrightnessLevelSchema.nullable(),
});
export type IntenticOsBrightness = z.infer<typeof IntenticOsBrightnessSchema>;

// Read without a level, set with one; the answer is the same.
export const icOsBrightnessArgs = (percent?: number): string[] => [
    "os",
    "display",
    "brightness",
    ...(percent === undefined ? [] : [String(IntenticOsBrightnessLevelSchema.parse(Math.round(percent)))]),
    "--json",
];
