import { emit } from "@tauri-apps/api/event";
import type { LocalBrowserPlace } from "@intentic/web/local-host";

/* A DIALOG OF A PROGRAM'S, STOOD IN FOR ON A DEV SERVER (src-tauri/src/shell/picture.rs): `?dialog` has one over each program's
   window, a window of its own above everything this page draws, and wider than most panes; `?dialog=late` has it come up two
   seconds after something hangs there. */

const asked = new URLSearchParams(window.location.search).get(`dialog`);
const SIZE = { width: 1080, height: 240 };
const LATE_MS = 2000;

interface Dialog {
    readonly look: HTMLCanvasElement;
    at: { readonly x: number; readonly y: number };
}
const dialogs = new Map<number, Dialog>();
let windows: readonly { readonly id: number; readonly at: LocalBrowserPlace; readonly isUp: boolean }[] = [];

const drawn = (): HTMLCanvasElement => {
    const look = Object.assign(document.createElement(`canvas`), SIZE);
    look.style.cssText = `position:fixed;z-index:2147483647;border-radius:14px`;
    const pen = look.getContext(`2d`);
    if (pen !== null) {
        pen.beginPath();
        pen.roundRect(0, 0, SIZE.width, SIZE.height, 14);
        pen.fillStyle = `#3b4252`;
        pen.fill();
        pen.fillStyle = `#e8eaed`;
        pen.font = `bold 20px system-ui`;
        pen.fillText(`Save before you quit?`, 28, 48);
        pen.fillStyle = `#5b8def`;
        pen.fillRect(SIZE.width - 148, SIZE.height - 64, 120, 36);
    }
    document.documentElement.append(look);
    return look;
};
const open = (id: number): Dialog => {
    const dialog = { look: drawn(), at: { x: 0, y: 0 } };
    dialogs.set(id, dialog);
    void emit(`browser://dialogs`);
    return dialog;
};
const late = new Set<number>();
const isDue = (id: number, isUp: boolean): boolean => {
    if (asked === `late` && !isUp && !late.has(id)) {
        late.add(id);
        setTimeout(() => {
            open(id);
            layDialogs(windows);
        }, LATE_MS);
    }
    return asked === ``;
};

/** Each program's window in front, where that is or would be, and whether it is there or has a picture in its place. */
export const layDialogs = (now: typeof windows): void => {
    if (asked === null) {
        return;
    }
    windows = now;
    dialogs.forEach(({ look }) => (look.style.display = `none`));
    for (const { id, at, isUp } of windows) {
        const dialog = dialogs.get(id) ?? (isDue(id, isUp) ? open(id) : undefined);
        if (dialog !== undefined) {
            const x = Math.max(at.x, at.x + Math.floor((at.width - SIZE.width) / 2));
            dialog.at = { x: Math.max(0, Math.min(x, window.innerWidth - SIZE.width)), y: at.y + Math.floor((at.height - SIZE.height) / 2) };
            Object.assign(dialog.look.style, { left: `${dialog.at.x}px`, top: `${dialog.at.y}px`, display: isUp ? `block` : `none` });
        }
    }
};

/** Those over the windows of tabs `own` in one picture as large as this page, none where there are none. */
export const dialogsPicture = async (own: readonly number[]): Promise<ArrayBuffer> => {
    const there = windows.flatMap(({ id }) => (own.includes(id) ? (dialogs.get(id) ?? []) : []));
    if (there.length === 0) {
        return new ArrayBuffer(0);
    }
    const canvas = new OffscreenCanvas(window.innerWidth, window.innerHeight);
    there.forEach(({ look, at }) => canvas.getContext(`2d`)?.drawImage(look, at.x, at.y));
    return (await canvas.convertToBlob({ type: `image/png` })).arrayBuffer();
};
