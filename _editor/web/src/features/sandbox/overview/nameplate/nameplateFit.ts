import { ref, watch, type Ref } from "vue";

/* HOW THE OVERVIEW'S HEADING FITS ITS WIDTH. The heading is the sandbox's name and, at its far end, two facts: the image
   it runs and the version installed. They give way in this order as the pane narrows (2026-12-05):

   1. All on one line, the image's reference in full.
   2. The image folds to its icon, which says the reference on hover and copies it on a press. The version keeps its
      size: it is a few characters a reader looks for, the image a long name a reader copies.
   3. The facts drop under the name, on the name's own edge, the image unfolding again if that line has room for it.
   4. Only a name wider than the whole heading is cut, and its tooltip says it whole.

   CSS cannot choose this on its own: flex-wrap breaks a line on the image's full width, so the facts dropped to their
   own line long before folding the image would have kept them beside the name, and a container query cannot know how
   long a reference is. So the choice is made here, from widths that do not depend on it: the column beside the logo,
   the name's own width, the version's, and the image's at rest and folded. Nothing measured changes when the answer
   does, so a resize cannot flip it back and forth. */

/** The widths the choice is made from, in CSS pixels. A fact the heading does not show is 0. */
export interface NameplateWidths {
    /** The column right of the logo, which the name and its facts share. */
    readonly area: number;
    /** The name with what rides on it (the rename pencil, an availability badge), as wide as it wants to be. */
    readonly name: number;
    /** Between the name and its facts when they share a line. */
    readonly gap: number;
    /** The version chip, which never folds. */
    readonly version: number;
    /** Between the image chip and the version chip. */
    readonly factsGap: number;
    /** The image chip folded to its icon. */
    readonly imageFolded: number;
    /** The image chip with its whole reference. */
    readonly imageWhole: number;
}

export interface NameplateFit {
    /** The facts sit under the name rather than beside it. */
    readonly stacked: boolean;
    /** The image chip spells its reference out; false folds it to its icon. */
    readonly imageWhole: boolean;
}

// Half a pixel of slack: a fractional width read back a hair under what was laid out must not fold a chip that fits.
const SLACK = 0.5;

/** Where the facts go and whether the image spells itself out, for the widths the heading has. */
export const fitNameplate = (widths: NameplateWidths): NameplateFit => {
    const { area, name, gap, version, factsGap, imageFolded, imageWhole } = widths;
    const hasImage = imageWhole > 0;
    const between = hasImage && version > 0 ? factsGap : 0;
    // What the facts need at their narrowest: the version whole and the image folded.
    const narrowest = version + between + (hasImage ? imageFolded : 0);
    const stacked = narrowest > 0 && name + gap + narrowest > area + SLACK;
    if (!hasImage) {
        return { stacked, imageWhole: true };
    }
    const line = stacked ? area : area - name - gap;
    return { stacked, imageWhole: imageWhole <= line - version - between + SLACK };
};

/** The heading's elements the widths are read from. `image` and `imageText` are the image chip and its reference. */
export interface NameplateParts {
    readonly area: Ref<HTMLElement | undefined>;
    readonly name: Ref<HTMLElement | undefined>;
    readonly version: Ref<HTMLElement | undefined>;
    readonly image: Ref<HTMLElement | undefined>;
    readonly imageText: Ref<HTMLElement | undefined>;
    /** What the facts say, as one string. A folded reference is a 1px box whose size never changes, so a new one
     *  re-measures here. */
    readonly said: () => string;
}

const px = (value: string): number => Number.parseFloat(value) || 0;
const widthOf = (el: HTMLElement | undefined): number => el?.getBoundingClientRect().width ?? 0;

/** Keeps the heading's fit current as the pane, the name or a fact changes width. Without a ResizeObserver (a test's
 *  DOM) it stays on one line with the image whole. */
export const useNameplateFit = (parts: NameplateParts): Ref<NameplateFit> => {
    const fit = ref<NameplateFit>({ stacked: false, imageWhole: true });

    const measure = (): void => {
        const area = parts.area.value;
        if (area === undefined) {
            return;
        }
        const image = parts.image.value;
        const text = parts.imageText.value;
        let imageFolded = 0;
        let imageWhole = 0;
        if (image !== undefined && text !== undefined) {
            const gapInside = px(getComputedStyle(image).columnGap);
            // The chip's own width less its reference, while the reference is laid out beside the icon; folded, the
            // reference is visually hidden (out of the flow, still read by a screen reader) and the chip is the icon.
            imageFolded = widthOf(image) - (fit.value.imageWhole ? widthOf(text) + gapInside : 0);
            // `scrollWidth` is the reference's whole width in either state: hidden, it is clipped, not reflowed.
            imageWhole = imageFolded + gapInside + text.scrollWidth;
        }
        const facts = parts.version.value?.parentElement ?? image?.parentElement;
        const next = fitNameplate({
            area: widthOf(area),
            name: widthOf(parts.name.value),
            gap: px(getComputedStyle(area).columnGap),
            version: widthOf(parts.version.value),
            factsGap: facts === undefined || facts === null ? 0 : px(getComputedStyle(facts).columnGap),
            imageFolded,
            imageWhole,
        });
        if (next.stacked !== fit.value.stacked || next.imageWhole !== fit.value.imageWhole) {
            fit.value = next;
        }
    };

    // What is watched: the column, and each part whose own width can change (a rename, a new version, a font that
    // loaded late). The parts come and go with the facts the sandbox reports, so each new set gets its own observer,
    // whose first report is the first measure.
    watch(
        () => [parts.area.value, parts.name.value, parts.version.value, parts.imageText.value],
        (elements, _, onCleanup) => {
            if (!(`ResizeObserver` in globalThis)) {
                return;
            }
            const observer = new ResizeObserver(measure);
            for (const el of elements) {
                if (el !== undefined) {
                    observer.observe(el);
                }
            }
            onCleanup(() => observer.disconnect());
        },
        { immediate: true, flush: `post` },
    );
    watch(parts.said, measure, { flush: `post` });

    return fit;
};
