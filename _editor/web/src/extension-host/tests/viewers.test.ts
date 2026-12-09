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

describe(`ext-viewers`, () => {
    it(`registers a viewer for every format the app previews`, () => {
        const ids = activateAndCaptureViewers()
            .map((viewer) => viewer.id)
            .toSorted();
        expect(ids).toEqual([`docx`, `epub`, `heic`, `image`, `media`, `odf-slides`, `odf-text`, `pdf`, `pptx`, `rtf`, `svg`, `tiff`, `xlsx`]);
    });

    it(`declares each viewer in the manifest with its file extensions and fetch kind`, () => {
        const declared = new Map((viewers.manifest.contributes?.viewers ?? []).map((viewer) => [viewer.id, viewer]));
        expect(declared.get(`image`)).toEqual({
            id: `image`,
            extensions: [`png`, `jpg`, `jpeg`, `gif`, `webp`, `avif`, `bmp`, `ico`],
            fetch: `blob`,
        });
        // SVG is fetched as TEXT: it is markup, and one read serves both the picture and the Source toggle.
        expect(declared.get(`svg`)).toEqual({ id: `svg`, extensions: [`svg`], fetch: `text` });
        expect(declared.get(`pdf`)).toEqual({ id: `pdf`, extensions: [`pdf`], fetch: `blob` });
        // The pictures only Safari decodes stream like media: the viewer reads a TIFF itself, and a HEIC's converted copy is
        // the same address with `playable` added.
        expect(declared.get(`tiff`)).toEqual({ id: `tiff`, extensions: [`tif`, `tiff`], fetch: `url` });
        expect(declared.get(`heic`)).toEqual({ id: `heic`, extensions: [`heic`, `heif`], fetch: `url` });
        // The one format with a compare reading: its diff is drawn as one marked document, not two sides.
        // With macros or as a template it is the same package, read the same way.
        expect(declared.get(`docx`)).toEqual({ id: `docx`, extensions: [`docx`, `docm`, `dotx`, `dotm`], fetch: `blob`, compare: true });
        // One viewer for both spreadsheet formats: its worker decides which it is from the bytes.
        expect(declared.get(`xlsx`)).toEqual({ id: `xlsx`, extensions: [`xlsx`, `xlsm`, `xltx`, `xltm`, `ods`, `ots`], fetch: `blob` });
        expect(declared.get(`pptx`)).toEqual({ id: `pptx`, extensions: [`pptx`, `pptm`, `ppsx`, `ppsm`, `potx`, `potm`], fetch: `blob` });
        expect(declared.get(`odf-text`)).toEqual({ id: `odf-text`, extensions: [`odt`, `ott`], fetch: `blob` });
        expect(declared.get(`odf-slides`)).toEqual({ id: `odf-slides`, extensions: [`odp`, `otp`, `odg`, `otg`], fetch: `blob` });
        expect(declared.get(`rtf`)).toEqual({ id: `rtf`, extensions: [`rtf`], fetch: `blob` });
        expect(declared.get(`epub`)).toEqual({ id: `epub`, extensions: [`epub`], fetch: `blob` });
    });

    // Every office format a maker is likely to drop into a workspace, and the one thing that must never happen to
    // one: two viewers claiming it, where the loser is decided by registration order.
    it(`claims each document format exactly once`, () => {
        const claims = new Map<string, string>();
        for (const viewer of viewers.manifest.contributes?.viewers ?? []) {
            for (const extension of viewer.extensions) {
                expect(claims.get(extension)).toBeUndefined();
                claims.set(extension, viewer.id);
            }
        }
        for (const extension of [`docx`, `docm`, `xlsx`, `xlsm`, `pptx`, `pptm`, `ppsx`, `pdf`, `odt`, `ods`, `odp`, `odg`, `rtf`, `epub`]) {
            expect(claims.has(extension)).toBe(true);
        }
    });

    // Media streams from an address: a blob fetch would download the whole file before the first frame, and hold all of a
    // film in the tab.
    // Audio and video share one entry because the player decides which it is from the decoded track, not the extension.
    it(`declares audio and video as one streaming viewer`, () => {
        const media = (viewers.manifest.contributes?.viewers ?? []).find((viewer) => viewer.id === `media`);
        expect(media?.fetch).toBe(`url`);
        expect(media?.extensions).toEqual(
            expect.arrayContaining([`mp3`, `wav`, `flac`, `m4a`, `aiff`, `wma`, `mp4`, `webm`, `mov`, `mkv`, `avi`, `mpg`, `flv`]),
        );
    });

    // The player takes a format this browser can't decode too, and says so over a Download button; what it must not do
    // is claim one the file tree calls something else, so the icon, the home's group and the tab all agree it's a
    // recording.
    it(`claims only what the format table calls audio or video`, () => {
        const media = (viewers.manifest.contributes?.viewers ?? []).find((viewer) => viewer.id === `media`);
        for (const extension of media?.extensions ?? []) {
            expect([`audio`, `video`], extension).toContain(formatOf(`clip.${extension}`).category);
        }
    });

    // A format a viewer draws is bytes to the rest of the app: one the table left unnamed would open in the text editor
    // as garbage wherever the viewer isn't asked (a diff, a search hit).
    it(`claims only what the format table calls binary, SVG aside`, () => {
        for (const viewer of viewers.manifest.contributes?.viewers ?? []) {
            for (const extension of viewer.extensions.filter((name) => name !== `svg`)) {
                expect(formatOf(`file.${extension}`).binary, extension).toBe(true);
            }
        }
    });

    it(`registers a compare component for the format whose manifest entry declares one, and for no other`, () => {
        const registered = new Map(activateAndCaptureViewers().map((viewer) => [viewer.id, viewer]));
        const declared = new Map((viewers.manifest.contributes?.viewers ?? []).map((viewer) => [viewer.id, viewer]));
        for (const [id, viewer] of registered) {
            expect(viewer.compare !== undefined).toBe(declared.get(id)?.compare === true);
        }
        expect(typeof registered.get(`docx`)?.compare).toBe(`function`);
    });

    it(`registers only viewer ids the manifest declares (the host gates the rest)`, () => {
        const declared = new Set((viewers.manifest.contributes?.viewers ?? []).map((viewer) => viewer.id));
        for (const viewer of activateAndCaptureViewers()) {
            expect(declared.has(viewer.id)).toBe(true);
        }
    });
});
