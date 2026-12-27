import type { ImageMetadata } from "astro";
import type { Scheme } from "./look/look";
import { SITE_LOOKS } from "./look/worn";

// Shots from scripts/shots, which the nightly retakes, in src/assets/ not public/, so astro:assets emits a hashed, right-sized
// AVIF ladder. One set per look of the site, in the app's own twin of that look, paired by filename.
const files = import.meta.glob<{ default: ImageMetadata }>("../assets/product/*/*.webp", { eager: true });

export interface ShotCopy {
    readonly image: ImageMetadata;
    /** The scheme this copy is for, on a site that wears a look for each; absent when there is one copy for everybody. */
    readonly scheme: Scheme | undefined;
}

/** A shot in every look the site wears. */
export function shotCopies(name: string): readonly ShotCopy[] {
    return SITE_LOOKS.map(({ look, scheme, media }) => {
        const file = files[`../assets/product/${look}/${name}.webp`];
        if (file === undefined) {
            throw new Error(
                `No screenshot named "${name}" in the look "${look}". Take it with:\n` +
                    `  pnpm -C _site/site shots ${name} --look ${look}`,
            );
        }
        return { image: file.default, scheme: media === undefined ? undefined : scheme };
    });
}

// Srcset rungs, spaced to avoid wasted variants; top rung matches the widest shot, never upscaled.
export const SHOT_WIDTHS = [480, 768, 1024, 1440, 1920, 2560];

// The two column widths every page shares, as `sizes` values; both derive from the one shared layout shell.
export const COLUMN_SIZES = "(min-width: 80rem) 1232px, calc(100vw - 3rem)";
export const HALF_COLUMN_SIZES = "(min-width: 80rem) 588px, (min-width: 64rem) calc((100vw - 6.5rem) / 2), calc(100vw - 3rem)";
