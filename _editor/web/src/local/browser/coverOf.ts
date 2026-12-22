import { onBeforeUnmount, onMounted, type Ref, ref, type ShallowRef } from "vue";

// WHETHER SOMETHING OF THIS PAGE'S LIES OVER THE WEB PAGE. A tab's page is a webview of its own laid over this one, so a
// menu, a dialog or the address bar's list drawn there would be under it. Every such surface is either a child of the body
// (the kit teleports each one there) or marked `data-over-page` where it is drawn in place, so those two are all there is
// to look at. A tooltip is not one: it is gone in a moment, and stilling a video for each is worse than its lower half lost.

export interface Box {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}

export const overlaps = (one: Box, other: Box): boolean =>
    one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;

const TOOLTIP = `.ui-tooltip, [role="tooltip"]`;

const drawn = (element: Element): boolean => {
    const { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && getComputedStyle(element).visibility !== `hidden`;
};

// A lane that lets presses through (the notifications') is only as big as what stands in it.
const surfacesOf = (element: Element): readonly Element[] =>
    getComputedStyle(element).pointerEvents === `none` ? [...element.children].flatMap(surfacesOf) : [element];

export const coversOf = (page: Document): readonly Element[] =>
    [...page.body.children]
        .filter((child) => child.id !== `app` && !child.matches(TOOLTIP))
        .flatMap(surfacesOf)
        .concat([...page.querySelectorAll(`[data-over-page]`)])
        .filter(drawn);

export const useCovered = (stage: Readonly<ShallowRef<HTMLElement | null>>): Readonly<Ref<boolean>> => {
    const covered = ref(false);
    let frame = 0;
    const look = (): void => {
        frame = 0;
        const own = stage.value?.getBoundingClientRect();
        covered.value = own !== undefined && coversOf(document).some((surface) => overlaps(surface.getBoundingClientRect(), own));
    };
    const soon = (): void => {
        frame = frame === 0 ? requestAnimationFrame(look) : frame;
    };
    const changes = new MutationObserver(soon);
    onMounted(() => changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: [`style`, `class`] }));
    onBeforeUnmount(() => {
        changes.disconnect();
        cancelAnimationFrame(frame);
    });
    return covered;
};
