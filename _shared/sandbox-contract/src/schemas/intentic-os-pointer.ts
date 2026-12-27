import { z } from "zod";

// THE TOUCHPAD AND THE MOUSE of a machine on Intentic OS, one of its own settings (intentic-os.ts): what `ic os pointer`
// prints and is asked, held to the same golden (golden/intentic-os.json).

// `ic os pointer status --json` (2026-12-22): how the touchpad and the mouse move the pointer, each null while none is
// plugged in. `speed` is -100 to 100 with 0 as the device's own; `tap` whether a tap on the touchpad clicks;
// `naturalScroll` whether the page follows the fingers rather than the wheel; `acceleration` whether a quick move of the
// mouse carries the pointer further than a slow one (off is Windows' "Enhance pointer precision" off).
const pointerSpeed = z.number().int().min(-100).max(100);
export const IntenticOsTouchpadSchema = z.object({ tap: z.boolean(), naturalScroll: z.boolean(), speed: pointerSpeed });
export type IntenticOsTouchpad = z.infer<typeof IntenticOsTouchpadSchema>;
export const IntenticOsMouseSchema = z.object({
    naturalScroll: z.boolean(),
    speed: pointerSpeed,
    // Images from before it could be switched omit it.
    acceleration: z.boolean().optional(),
});
export type IntenticOsMouse = z.infer<typeof IntenticOsMouseSchema>;
export const IntenticOsPointerStatusSchema = z.object({
    touchpad: IntenticOsTouchpadSchema.nullable(),
    mouse: IntenticOsMouseSchema.nullable(),
    // Shared by both devices. Images from before the cursor themes omit it.
    highVisibility: z.boolean().optional(),
});
export type IntenticOsPointerStatus = z.infer<typeof IntenticOsPointerStatusSchema>;
export const IntenticOsPointerDeviceSchema = z.enum(["touchpad", "mouse"]);
export type IntenticOsPointerDevice = z.infer<typeof IntenticOsPointerDeviceSchema>;
/** A change to one pointing device: at least one of the four, `tap` on a touchpad only and `acceleration` on a mouse only. */
export interface IntenticOsPointerChange {
    readonly tap?: boolean;
    readonly naturalScroll?: boolean;
    readonly speed?: number;
    readonly acceleration?: boolean;
}

export const icOsPointerStatusArgs = (): string[] => ["os", "pointer", "status", "--json"];
export const icOsPointerVisibilityArgs = (on: boolean): string[] => ["os", "pointer", "high-visibility", on ? "on" : "off", "--json"];
// Answers with the status after (`--json`). A speed goes as one word (`--speed=-20`), or a negative one would read as a flag.
export const icOsPointerSetArgs = (device: IntenticOsPointerDevice, change: IntenticOsPointerChange): string[] => {
    const args = ["os", "pointer", "set", IntenticOsPointerDeviceSchema.parse(device)];
    if (change.tap !== undefined) {
        if (device !== "touchpad") {
            throw new Error("only a touchpad takes a tap for a click");
        }
        args.push("--tap", change.tap ? "on" : "off");
    }
    if (change.naturalScroll !== undefined) {
        args.push("--natural-scroll", change.naturalScroll ? "on" : "off");
    }
    if (change.speed !== undefined) {
        args.push(`--speed=${pointerSpeed.parse(Math.round(change.speed))}`);
    }
    if (change.acceleration !== undefined) {
        if (device !== "mouse") {
            throw new Error("only a mouse's acceleration can be switched");
        }
        args.push("--acceleration", change.acceleration ? "on" : "off");
    }
    if (args.length === 4) {
        throw new Error("a pointer change names a tap, a scroll direction, a speed, an acceleration, or several");
    }
    return [...args, "--json"];
};
