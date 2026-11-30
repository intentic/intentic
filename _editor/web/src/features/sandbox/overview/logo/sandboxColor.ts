import { nearestSwatch, SWATCHES, swatchHex } from "@intentic/ui";
import { readLogoStyle } from "./presets";

// A SANDBOX'S OWN COLOUR, the one its rail, wallpaper and composer are tinted with so two sandboxes open side by side are
// told apart at a glance (useSandboxColor.ts paints it). It is the sandbox's, set by its owner and the same for
// every member, never a reader's preference: a teammate's "the teal one" has to be teal for everyone.
//
// Every sandbox has one, picked or not, so the cue works from the first day:
// 1. the owner's pick (`color` on the platform's row);
// 2. else the colour of its preset logo (logo/presets.ts), the one colour the owner already chose for it;
// 3. else one derived from its id, stable across browsers and sessions with nothing stored.
// Each lands on the nearest of the picker's swatches, so whatever arrives reads at the same strength in light and dark,
// and the picker can always say which one is worn.

// The derived colour comes from the hued swatches only: stone is a near-grey, and a sandbox nobody coloured should
// still read as a colour. Taken in hue order rather than the picker's, so laying the picker out differently never
// repaints a sandbox nobody coloured.
const DERIVED = SWATCHES.filter((swatch) => swatch.key !== `stone`)
    .toSorted((a, b) => a.hue - b.hue)
    .map(swatchHex);

const HEX = /^#[0-9a-f]{6}$/iu;

const seeded = (seed: string): string => {
    let hash = 0;
    for (const char of seed) {
        hash = (hash * 31 + char.charCodeAt(0)) | 0;
    }
    return DERIVED[Math.abs(hash) % DERIVED.length]!;
};

/** What a sandbox row carries that its colour can come from. */
export interface ColoredSandbox {
    readonly id: string;
    readonly color?: string | null | undefined;
    readonly image?: string | null | undefined;
}

/** The colour a sandbox is painted in, as `#rrggbb` on the swatch ladder. */
export const sandboxColor = (sandbox: ColoredSandbox): string => {
    const picked = sandbox.color ?? ``;
    if (HEX.test(picked)) {
        return nearestSwatch(picked);
    }
    const preset = readLogoStyle(sandbox.image);
    return preset === undefined ? seeded(sandbox.id) : nearestSwatch(preset.color);
};

/** The hue of the sandbox's colour, in degrees: what an `Avatar` fills a face with, for a list that names it among people. */
export const sandboxHue = (sandbox: ColoredSandbox): number => {
    const hex = sandboxColor(sandbox);
    const channel = (at: number): number => Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    const [red, green, blue] = [channel(1), channel(3), channel(5)];
    const high = Math.max(red, green, blue);
    const span = high - Math.min(red, green, blue);
    if (span === 0) {
        return 0;
    }
    const sixth = high === red ? ((green - blue) / span) % 6 : high === green ? (blue - red) / span + 2 : (red - green) / span + 4;
    return Math.round((sixth * 60 + 360) % 360);
};
