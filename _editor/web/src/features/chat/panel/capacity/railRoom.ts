import { canAnimate, FOLD_EASE, FOLD_MS, lessMotion } from "@intentic/ui/motion";
import { type Ref, watch } from "vue";

/** How far right of its place a pane's content is drawn just now, in pixels: 0 but while it slides (`useRailRoom`). */
export const slidBy = (content: Element | null): number => (content === null ? 0 : Number.parseFloat(getComputedStyle(content).marginLeft) || 0);

// THE CHAT'S COLUMNS MAKE ROOM FOR THE RAIL. The rail (its checklist, then Usage left) arriving narrows each pane by its
// width and the reading column re-centres in what is left; leaving, the column widens back. Drawn at once at its new
// width, the column then slides from where its text started to where it starts now, on the board's own fold (fold.ts),
// rather than jumping sideways under the reader. By the left edge, where every line starts and the eye holds on, so a
// column whose width changed a lot (a drag that ran far past where the rail fits) never slides out past the panel's own
// edge. Measured off each pane's footer, which stands in the column like the transcript above it; the whole of the pane's
// content moves.
// It slides by its margins, equal and opposite, so its width holds and no row is laid out again. Never by a transform:
// under one, a background `fixed` to the window is painted against its own box, and stays so until something repaints it.
// The ground a held prompt and the composer lay over the turns (skins/sunset.css, silver.css) stood out as a patch across
// the chat while its edge was dragged (2026-12-30, the owner).
// `moved` is told once the column stands at its new place, for what is read off its box (the bar's line, barLine.ts): it
// moves without resizing, which no observer reports.
export const useRailRoom = (panel: Readonly<Ref<HTMLElement | undefined>>, rail: () => boolean, moved: () => void): void => {
    const footers = (): HTMLElement[] => [...(panel.value?.querySelectorAll<HTMLElement>(`.chat-pane [data-lane-floor]`) ?? [])];
    let before: Map<HTMLElement, number> | undefined;
    watch(
        rail,
        () => {
            before = lessMotion() ? undefined : new Map(footers().map((footer) => [footer, footer.getBoundingClientRect().left]));
        },
        { flush: `pre` },
    );
    watch(
        rail,
        () => {
            const was = before;
            before = undefined;
            moved();
            if (was === undefined) {
                return;
            }
            for (const footer of footers()) {
                const from = was.get(footer);
                const content = footer.parentElement;
                const dx = from === undefined ? 0 : from - footer.getBoundingClientRect().left;
                if (Math.abs(dx) >= 0.5 && canAnimate(content)) {
                    content.animate(
                        [
                            { marginLeft: `${dx}px`, marginRight: `${-dx}px` },
                            { marginLeft: `0px`, marginRight: `0px` },
                        ],
                        { duration: FOLD_MS, easing: FOLD_EASE },
                    );
                }
            }
        },
        { flush: `post` },
    );
};
