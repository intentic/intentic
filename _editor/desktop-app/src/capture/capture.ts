import { invoke } from "@tauri-apps/api/core";
import type { Area } from "./area";

// THE PRINT SCREEN KEY'S PAGES (src-tauri/src/shell/capture.rs): the still screen a part is chosen from, one window per
// monitor, the card of what was taken, and the buttons of a recording. The app holds all of it: it says that something
// changed, and the page asks for the whole of what it is to draw. Areas are in the picture's own pixels.

declare global {
    interface Window {
        /** A window of this flow (capture.rs `build`). */
        __INTENTIC_CAPTURE__?: boolean;
    }
}

/** The app's word that the scene is another one (capture.rs `CHANGED`). */
export const CAPTURE_EVENT = `intentic-capture`;

export const isCapture = (): boolean => window.__INTENTIC_CAPTURE__ === true;

/** A sandbox on this computer it can go to. */
export interface Destination {
    readonly id: string;
    readonly name: string;
    readonly image: string | null;
}

export type Sound = `none` | `computer` | `microphone`;

export interface Target {
    readonly kind: `screen` | `tab` | `window` | `part`;
    readonly area: Area;
}

/** The still screen. */
export interface ScreenScene {
    readonly is: `screen`;
    readonly turn: number;
    /** The monitor's, in the page's pixels. */
    readonly size: readonly [number, number];
    readonly pixels: readonly [number, number];
    readonly targets: readonly Target[];
    /** A page there goes on past the screen. */
    readonly tall: boolean;
    /** The person is at this monitor. */
    readonly here: boolean;
    readonly video: boolean;
    /** Into the sandbox too, without Ctrl. */
    readonly also: boolean;
    readonly sound: Sound;
    /** The one it goes to is the first. */
    readonly sandboxes: readonly Destination[];
    /** The picture is a page's from its top to its end, not the monitor's. */
    readonly whole: boolean;
    /** A picture opened again, with what was drawn on it (marks.ts). */
    readonly again: { readonly area: Area | null; readonly marks: string } | null;
}

export type Sent =
    { readonly is: `no` | `going` | `waking` } | { readonly is: `there`; readonly path: string } | { readonly is: `failed`; readonly why: string };

export type Read = { readonly is: `no` | `going` | `copied` | `empty` | `unable` } | { readonly is: `failed`; readonly why: string };

/** What was taken. */
export interface CardScene {
    readonly is: `card`;
    readonly turn: number;
    readonly size: readonly [number, number];
    readonly video: { readonly seconds: number; readonly bytes: number } | null;
    readonly to: Destination | null;
    readonly sent: Sent;
    readonly text: Read;
    readonly saved: boolean;
    /** Why the clipboard does not have it. */
    readonly failed: string | null;
    /** All of a page was asked for, and the page gave none: it is what was seen of it. */
    readonly partly: boolean;
    /** A recording that broke off, of which there is nothing to play: the picture is of how it began. */
    readonly lost: boolean;
}

export interface RecordingScene {
    readonly is: `recording`;
    readonly turn: number;
    /** None before its first frame. */
    readonly seconds: number | null;
    readonly sound: Sound;
}

export type Scene = ScreenScene | CardScene | RecordingScene;

export type CardAct = `edit` | `send` | `chat` | `save` | `open` | `text` | `close`;

export const readScene = (): Promise<Scene | null> => invoke(`capture_scene`);
/** A screen's pixels, four bytes each; the card's, a PNG. */
export const readPicture = (): Promise<ArrayBuffer> => invoke(`capture_picture`);
/** The window is shown once its page is drawn. */
export const drawn = (turn: number): Promise<void> => invoke(`capture_drawn`, { turn });

export const leave = (): Promise<void> => invoke(`capture_leave`);
export const setCapture = (change: { video?: boolean; also?: boolean }): Promise<void> => invoke(`capture_set`, change);
export const chooseCapture = (change: { sound?: Sound; sandbox?: string }): Promise<void> => invoke(`capture_choose`, change);
export const take = (area: Area, also: boolean): Promise<void> => invoke(`capture_take`, { area, also });
export const takePage = (also: boolean): Promise<void> => invoke(`capture_page`, { also });
export const copyColour = (colour: string): Promise<void> => invoke(`capture_colour`, { colour });

/** The picture as drawn on, with what was drawn, to go on from. */
export const keepDrawn = async (png: Uint8Array, area: Area, marks: string, also: boolean): Promise<void> => {
    await invoke(`capture_marks`, { area, marks, also });
    await invoke(`capture_keep`, png);
};

export const countsDown = (): Promise<void> => invoke(`capture_counts`);
export const record = (area: Area, also: boolean, sound: Sound): Promise<void> => invoke(`capture_record`, { area, also, sound });
export const stopRecording = (keeps: boolean): Promise<void> => invoke(`capture_stop`, { keeps });
export const cardAct = (act: CardAct): Promise<void> => invoke(`capture_act`, { act });

/** 0:07, 12:30, 1:02:03. Pure. */
export const clock = (seconds: number): string => {
    const whole = Math.max(0, Math.floor(seconds));
    const [hours, minutes, rest] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
    const two = (part: number): string => String(part).padStart(2, `0`);
    return hours > 0 ? `${hours}:${two(minutes)}:${two(rest)}` : `${minutes}:${two(rest)}`;
};
