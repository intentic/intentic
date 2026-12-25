// SPDX-License-Identifier: AGPL-3.0-only
import { unstubbed } from "@intentic/testing";
import { MEDIA_LIMIT_MB } from "../../../src/protocol.js";
import {
    freshMediaBase,
    insertMedia,
    insertsMedia,
    type MediaWindow,
    MEDIA_NAME_PREFIX,
    refusalOf,
} from "./media-insert.js";

// What the page decides before the browser reads a picked file, and the name the medium and its poster share, which
// x2t must read as "a picture with media" or the medium is lost when the presentation is saved.

const MB = 1024 * 1024;

test.each([
    [{}, true],
    [{ fileType: `PPTM` }, true],
    // x2t would not write the medium back into these, or nothing is saved.
    [{ fileType: `odp` }, false],
    [{ fileType: `ppt`, saveable: false }, false],
    [{ mode: `view` as const }, false],
    [{ documentType: `word` as const, fileType: `docx` }, false],
])(`media in a presentation opened as %j is offered: %s`, (over, offered) => {
    expect(insertsMedia({ documentType: `slide`, mode: `edit`, saveable: true, fileType: `pptx`, ...over })).toBe(offered);
});

describe(`refusalOf`, () => {
    it(`refuses a file over the limit, and one of another kind or format`, () => {
        expect(refusalOf(`video`, { name: `long.mp4`, size: MEDIA_LIMIT_MB * MB + 1 })).toBe(`too-large`);
        expect(refusalOf(`video`, { name: `old.wmv`, size: MB })).toBe(`unreadable`);
        expect(refusalOf(`audio`, { name: `clip.mp4`, size: MB })).toBe(`unreadable`);
        expect(refusalOf(`video`, { name: `noextension`, size: MB })).toBe(`unreadable`);
    });
});

describe(`freshMediaBase`, () => {
    it(`names the pair the way x2t pairs a picture with its medium`, () => {
        const base = freshMediaBase(() => false, () => `k3x9`);
        expect(base).toBe(`${MEDIA_NAME_PREFIX}_k3x9`);
        // x2t's test: "display", a digit whose 8 bit says media, then "image" straight after it.
        const marked = /display([1-9])image/.exec(base);
        expect(Number(marked?.[1]) & 8).toBe(8);
    });

});

const frameWith = (provided: Partial<MediaWindow>): Window & MediaWindow => unstubbed<Window & MediaWindow>(`frame`, provided);

it(`refuses an oversized file before registering anything with the editor`, async () => {
    const added: string[] = [];
    const frame = frameWith({
        Asc: { editor: { WordControl: { m_oLogicDocument: { addImages: () => added.push(`picture`) } } } },
        AscCommon: { g_oDocumentUrls: { addImageUrl: (name: string) => added.push(name), getUrl: () => undefined } },
    });
    const file = new File([new Uint8Array(1)], `long.mp4`, { type: `video/mp4` });
    Object.defineProperty(file, `size`, { value: MEDIA_LIMIT_MB * MB + 1 });
    expect(await insertMedia(frame, `video`, file)).toBe(`too-large`);
    expect(added).toEqual([]);
});
