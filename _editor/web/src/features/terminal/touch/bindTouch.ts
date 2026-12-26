import { useDevice } from "@intentic/ui";
import type { Terminal } from "@xterm/xterm";
import { setTerminalFontPx, terminalFontPx } from "./terminalFont";
import { touchScroll, type TouchPoint } from "./touchScroll";

// Wires a finger on one terminal's host to its xterm (touchScroll.ts): the output while a shell has the screen, and the
// program in front when it has taken the screen or the mouse (vim, less, an agent's own screen), which is sent the wheel
// a mouse would have turned. The page gives up its own panning over the pane in CSS (TerminalPanel.vue, `touch-action`).

// A program that has the mouse moves about three rows a notch.
const ROWS_PER_NOTCH = 2;

const hasMouse = (term: Terminal): boolean => ![`none`, `x10`].includes(term.modes.mouseTrackingMode);
const programScrolls = (term: Terminal): boolean => hasMouse(term) || term.buffer.active.type === `alternate`;

const turnWheel = (term: Terminal, notches: number, at: TouchPoint): void => {
    for (let turned = 0; turned < Math.abs(notches); turned += 1) {
        // To xterm's own listener on its element and no further: nothing else on the page is being scrolled.
        term.element?.dispatchEvent(
            new WheelEvent(`wheel`, { deltaY: Math.sign(notches), deltaMode: WheelEvent.DOM_DELTA_LINE, clientX: at.clientX, clientY: at.clientY, cancelable: true }),
        );
    }
};

const scrollRows = (term: Terminal, rows: number): boolean => {
    const before = term.buffer.active.viewportY;
    term.scrollLines(rows);
    return term.buffer.active.viewportY !== before;
};

/** Listens on `host` for as long as it lives; the answer stops a coast still under way. */
export const bindTerminalTouch = (term: Terminal, host: HTMLElement): (() => void) => {
    const { keyboardOpen } = useDevice();
    let pinchedFrom = 0;
    // The program in front as the finger landed: one that quits mid-flick leaves nothing of the flick for the shell.
    let forProgram = false;
    // Whether the finger landed with the keyboard up. The focus alone does not say so: a terminal just opened has it with
    // the keyboard still down.
    let typing = false;
    const gesture = touchScroll({
        rowHeight: () => {
            const row = (term.element?.querySelector(`.xterm-screen`)?.clientHeight ?? 0) / term.rows;
            return hasMouse(term) ? row * ROWS_PER_NOTCH : row;
        },
        scroll: (rows, at) => {
            if (programScrolls(term) !== forProgram) {
                return false;
            }
            if (!forProgram) {
                return scrollRows(term, rows);
            }
            turnWheel(term, rows, at);
            return true;
        },
        pinchStart: () => (pinchedFrom = terminalFontPx()),
        pinch: (ratio) => setTerminalFontPx(pinchedFrom * ratio),
        frame: (run) => {
            const view = host.ownerDocument.defaultView ?? window;
            const asked = view.requestAnimationFrame(run);
            return () => view.cancelAnimationFrame(asked);
        },
    });
    const byFinger = (heard: (point: TouchPoint) => void) => (event: PointerEvent): void => {
        if (event.pointerType === `touch`) {
            heard(event);
        }
    };
    host.addEventListener(
        `pointerdown`,
        byFinger((point) => {
            forProgram = programScrolls(term);
            typing = keyboardOpen.value;
            gesture.down(point);
        }),
    );
    host.addEventListener(`pointermove`, byFinger(gesture.move));
    host.addEventListener(`pointerup`, byFinger(gesture.up));
    host.addEventListener(`pointercancel`, byFinger(gesture.cancel));
    // Holding opens the menu over the output. xterm takes the focus for it, as for a right click, and the keyboard came up
    // over half of what the reader was about to copy.
    host.addEventListener(
        `contextmenu`,
        byFinger(() => {
            if (!typing) {
                term.blur();
            }
        }),
    );
    // The tap that stops a coast is not a tap on the terminal: xterm would take the focus from it, and the keyboard would
    // come up over what the reader had just stopped to read.
    host.addEventListener(
        `mousedown`,
        (event) => {
            if (gesture.caught()) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
        },
        true,
    );
    return gesture.stop;
};
