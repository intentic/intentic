import { onMounted, onUnmounted, type Ref, watch } from "vue";
import { fitToContent } from "./desktop";

/// A height the page needs that is not in the measured column, or 0. Read as a floor, never as the answer.
export type HeightFloor = Ref<number>;

/* THE WINDOW IS AS TALL AS ITS PAGE (windows.rs `fit_to_content`). */
export function useFitToContent(content: Ref<HTMLElement | undefined>, floor?: HeightFloor): void {
    let observer: ResizeObserver | undefined;
    let frame: number | undefined;
    let reported = ``;
    let ratioQuery: MediaQueryList | undefined;
    const report = (): void => {
        frame = undefined;
        const element = content.value;
        if (element === undefined) {
            return;
        }
        // getBoundingClientRect, not offsetHeight: offsetHeight is rounded to the NEAREST integer, so a column
        // laid out at 450.4 asks for a 450-tall window and the page it was measured from overflows it by the
        // fraction — a scrollbar down a card that has nothing to scroll.
        const height = Math.max(Math.ceil(element.getBoundingClientRect().height), floor?.value ?? 0);
        // The ratio the page is drawn at, sent with the height: the window's own DPI scale is not always it (a webview
        // zoomed, or one left on another monitor's scale), and a height turned into pixels by the wrong one is a card cut
        // short by the difference, with a scrollbar down it.
        const ratio = window.devicePixelRatio;
        if (height === 0 || `${height}@${ratio}` === reported) {
            return;
        }
        reported = `${height}@${ratio}`;
        void fitToContent(height, ratio);
    };
    const schedule = (): void => {
        frame ??= requestAnimationFrame(report);
    };
    // A ratio moving (the window dragged to another monitor) resizes nothing in the column, so it is listened for.
    const watchRatio = (): void => {
        ratioQuery?.removeEventListener(`change`, onRatio);
        ratioQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
        ratioQuery.addEventListener(`change`, onRatio);
    };
    function onRatio(): void {
        watchRatio();
        schedule();
    }
    // The floor moving is a resize nothing in the column performed, so the observer never hears about it.
    if (floor !== undefined) {
        watch(floor, schedule);
    }
    onMounted(() => {
        const element = content.value;
        if (element === undefined) {
            return;
        }
        observer = new ResizeObserver(schedule);
        observer.observe(element);
        watchRatio();
        report();
    });
    onUnmounted(() => {
        observer?.disconnect();
        ratioQuery?.removeEventListener(`change`, onRatio);
        if (frame !== undefined) {
            cancelAnimationFrame(frame);
        }
    });
}
