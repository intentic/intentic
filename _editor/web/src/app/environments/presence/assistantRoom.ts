import { openDesktopLink } from "../desktop";
import { inIntenticBrowser } from "./intenticBrowser";

// THE ASSISTANT ON INTENTIC OS'S DESKTOP, and over whatever is in front by Super+Space (the app's browser/room.rs): what its
// page (features/home/AssistantAlone.vue) and the strip it stands on tell one another. The strip draws the picture round it and
// the apps under it, and has no part in what is written here but its first few words, which may be the name of one of them.

export type RoomWord =
    /** This page has something to show, and hears what it is told. */
    | { readonly is: `here` }
    | { readonly is: `typed`; readonly text: string }
    /** The keyboard goes on to what stands under it. */
    | { readonly is: `down` }
    /** Escape was pressed, which nothing here had a use for. */
    | { readonly is: `away` };

export const announceRoom = (word: RoomWord): void => {
    if (inIntenticBrowser()) {
        openDesktopLink(`intentic://window?${new URLSearchParams({ do: `room`, ...word }).toString()}`, word.is === `typed` ? `room` : undefined);
    }
};

// What the app takes as the name of something (its setup_link/bar.rs `is_label`).
const LONGEST = 40;
const UNPLAIN = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
/** What is written in `draft` where that could be the name of something; else nothing, and no more of it is said. Pure. */
export const nameIn = (draft: string): string => {
    const text = draft.trim();
    return Array.from(text).length > LONGEST || UNPLAIN.test(text) ? `` : text;
};

/** Where this page is on the strip's, and how large that is: they are parts of one picture. */
export interface RoomStands {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export type RoomTold =
    | ({ readonly is: `stands` } & RoomStands)
    /** The person is to write here. */
    | { readonly is: `keys` }
    /** What is written here was the name of something, and that was opened. */
    | { readonly is: `took` };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === `object` && value !== null;
const toldIn = (detail: unknown): RoomTold | undefined => {
    if (!isRecord(detail)) {
        return undefined;
    }
    const { is, x, y, width, height } = detail;
    if (is === `keys` || is === `took`) {
        return { is };
    }
    const isPlace = is === `stands` && typeof x === `number` && typeof y === `number` && typeof width === `number` && typeof height === `number`;
    return isPlace ? { is, x, y, width, height } : undefined;
};

const SAID = `intentic-room`;

/** Hears what the strip has to say to it, until the answer is called. */
export const onRoom = (told: (told: RoomTold) => void): (() => void) => {
    const hear = (event: Event): void => {
        const what = event instanceof CustomEvent ? toldIn(event.detail) : undefined;
        if (what !== undefined) {
            told(what);
        }
    };
    window.addEventListener(SAID, hear);
    return () => window.removeEventListener(SAID, hear);
};
