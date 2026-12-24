import type { IntenticApi, ViewerRegistration } from "@intentic/extension-api";
import * as viewers from "@intentic/ext-viewers";
import { formatOf } from "@intentic/ui/file-format";

// Exercises ext-viewers by calling activate() against a minimal fake IntenticApi, proving it registers every viewer its
// manifest declares.
// This is the only extension covering non-source file formats; a silent registration failure wouldn't throw, it would
// just fall back to downloads instead of previews.

const activateAndCaptureViewers = (): ViewerRegistration[] => {
    const registered: ViewerRegistration[] = [];
    const api = {
        viewers: {
            register: (viewer: ViewerRegistration) => {
                registered.push(viewer);
                return { dispose: () => {} };
            },
        },
    } as unknown as IntenticApi;
    viewers.activate(api, { extensionId: `test`, subscriptions: [] });
    return registered;
};

const declared = new Map((viewers.manifest.contributes?.viewers ?? []).map((viewer) => [viewer.id, viewer]));

describe(`ext-viewers`, () => {
    it(`registers every viewer its manifest declares and no other, with a compare component only where one is declared`, () => {
        const registered = activateAndCaptureViewers();
        expect(registered.map(({ id }) => id).toSorted()).toEqual([...declared.keys()].toSorted());
        for (const { id, compare } of registered) {
            expect({ id, compares: compare !== undefined }).toEqual({ id, compares: declared.get(id)?.compare === true });
        }
    });

    // Two viewers claiming one format would be decided by registration order. And a format a viewer draws is bytes to the
    // rest of the app: one the table left unnamed would open in the text editor as garbage wherever the viewer isn't asked.
    it(`claims each format once, and only what the format table calls binary, SVG aside`, () => {
        const extensions = [...declared.values()].flatMap((viewer) => viewer.extensions);
        expect(extensions.toSorted()).toEqual([...new Set(extensions)].toSorted());
        expect(extensions.filter((extension) => extension !== `svg` && formatOf(`file.${extension}`).binary !== true)).toEqual([]);
        expect(extensions).toEqual(expect.arrayContaining([`docx`, `xlsx`, `pptx`, `pdf`, `odt`, `ods`, `odp`, `rtf`, `epub`]));
    });

    // Media streams from an address: a blob fetch would download the whole file before the first frame, and hold all of a
    // film in the tab. What it claims is what the file tree calls a recording, so the icon, the group and the tab agree.
    it(`streams audio and video, and claims nothing else as media`, () => {
        const media = declared.get(`media`);
        expect(media?.fetch).toBe(`url`);
        const categories = (media?.extensions ?? []).map((extension) => formatOf(`clip.${extension}`).category);
        expect(new Set(categories)).toEqual(new Set([`audio`, `video`]));
    });
});
