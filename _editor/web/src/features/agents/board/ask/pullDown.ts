import { commits, rubberBand, SETTLE, springTiming, velocityTracker } from "@intentic/ui/motion";
import type { Ref } from "vue";

// PULLING THE SHEET DOWN BY ITS HANDLE. Let go far enough down, or thrown, it closes from where the finger left it, back
// into the line; short of that it springs up again. The kit's own drag (useSheetDrag.ts) throws a sheet off the screen,
// which this one never leaves by.

// The share of the sheet's height a release has to be heading past.
const CLOSES_AT = 0.3;

export interface PullDown {
    down(event: PointerEvent): void;
    move(event: PointerEvent): void;
    up(event: PointerEvent): void;
}

export const usePullDown = ({ sheet, close }: { readonly sheet: Readonly<Ref<HTMLElement | null>>; readonly close: () => void }): PullDown => {
    const track = velocityTracker();
    let from: number | undefined;
    let pulled = 0;

    return {
        down(event) {
            if (!event.isPrimary || sheet.value === null) {
                return;
            }
            (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
            from = event.clientY;
            pulled = 0;
            track.reset();
            track.push(event.timeStamp, event.clientY);
        },
        move(event) {
            const el = sheet.value;
            if (from === undefined || el === null) {
                return;
            }
            track.push(event.timeStamp, event.clientY);
            const raw = event.clientY - from;
            pulled = raw >= 0 ? raw : rubberBand(raw, el.offsetHeight * 0.15);
            el.style.transform = `translateY(${pulled}px)`;
        },
        up(event) {
            const el = sheet.value;
            if (from === undefined || el === null) {
                return;
            }
            from = undefined;
            const velocity = track.velocity(event.timeStamp);
            // A cancel is the browser taking the touch back, never a wish to close.
            if (event.type === `pointerup` && commits({ travel: pulled, velocity, extent: el.offsetHeight }, CLOSES_AT)) {
                close();
                return;
            }
            const timing = springTiming(-pulled, -velocity, SETTLE);
            el.style.transform = ``;
            if (timing.duration > 0 && pulled !== 0) {
                el.animate([{ transform: `translateY(${pulled}px)` }, { transform: `none` }], timing);
            }
        },
    };
};
