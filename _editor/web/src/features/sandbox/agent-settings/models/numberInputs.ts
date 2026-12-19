import type { z } from "zod";

// The control and the save read one schema, including its default; a second table of limits drifts silently.
export const numberSetting = (schema: z.ZodDefault<z.ZodNumber>) => ({
    min: schema.unwrap().minValue ?? undefined,
    max: schema.unwrap().maxValue ?? undefined,
    default: schema.parse(undefined),
});

interface NumberBounds {
    readonly min?: number;
    readonly max?: number;
}

export const clampCount = (value: number, bounds: NumberBounds): number =>
    Math.min(bounds.max ?? Infinity, Math.max(bounds.min ?? -Infinity, Math.round(value)));

// The commit function reads the input element, not a bound number, and falls back to `saved` when the field is empty or
// unparsable, since `Number("")` is 0 and would silently commit a false zero. The clamped value is written back to the
// input, since Vue won't repaint the box if the bound value didn't change.

// Whole number with caller-supplied bounds; the daemon owns the schema and rejects anything outside
// them, so this box must not accept what a save would refuse.
export const commitCount = (event: Event, saved: number, bounds: NumberBounds, apply: (value: number) => void): void => {
    const input = event.target as HTMLInputElement;
    const typed = Number(input.value);
    const count = input.value === `` || !Number.isFinite(typed) ? saved : clampCount(typed, bounds);
    input.value = String(count);
    apply(count);
};
