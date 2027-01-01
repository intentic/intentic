import { judgeShot } from "@intentic/web/features/chat/transcript/shots/judgeShot";
import type { ShotLook } from "@intentic/web/features/chat/transcript/shots/shotLook";
import type { ShotPictures } from "@intentic/web/features/chat/transcript/shots/shotPictures";
import { shotName } from "@intentic/web/features/chat/transcript/shots/shots";
import { shallowReactive } from "vue";
import { saveBytes } from "../download";
import { fileName } from "../renderers";

// The pictures a shared conversation came with, as the chat's strips and its viewer read a live one's
// (shotPictures.ts): the same copy at every size, since it is already in this page.

export interface SharedPicture {
    readonly url: string;
    readonly type: string;
    readonly bytes: Uint8Array;
}

// What a picture is judged at: the long side of the rendition the app judges by (shotLooks.ts).
const JUDGED_SIDE = 256;

const NOTHING = { url: undefined };

// The file's own name: the copy numbers each one (`files/3-after.png`), since two folders can hold the same.
const NUMBERED = /^\d+-(?=.)/u;
const given = (path: string): string => fileName(path).replace(NUMBERED, ``);

export const sharedPictures = (held: ReadonlyMap<string, SharedPicture>): ShotPictures => {
    const looks = shallowReactive(new Map<string, ShotLook>());
    const asked = new Set<string>();
    const judge = async (path: string, { bytes, type }: SharedPicture): Promise<void> => {
        // SAFETY: the bytes were opened by this page into an ordinary ArrayBuffer (open.ts), never a SharedArrayBuffer.
        looks.set(path, await judgeShot(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }), JUDGED_SIDE));
    };
    return {
        picture: (path) => held.get(path) ?? NOTHING,
        look: (path) => {
            const picture = held.get(path);
            if (picture === undefined) {
                return { plain: false, print: undefined, gone: true };
            }
            if (!asked.has(path)) {
                asked.add(path);
                void judge(path, picture);
            }
            return looks.get(path);
        },
        download: (path) => {
            const picture = held.get(path);
            if (picture !== undefined) {
                saveBytes(given(path), picture.type, picture.bytes);
            }
        },
        called: (path) => shotName(given(path)),
    };
};
