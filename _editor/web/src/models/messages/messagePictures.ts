// WHICH OF A MESSAGE'S FILES ARE PICTURES this window can draw, and the type their bytes are drawn as. The daemon hands
// every file back as plain bytes (application/octet-stream, under its own name), so the type comes from the name: an
// engine sniffs a PNG or a JPEG whatever it is labelled, but draws an SVG only when told it is one. A picture no engine
// draws (HEIC, TIFF, a camera's RAW) stays a file to download rather than a broken square.

const DRAWN = new Map([
    [`png`, `image/png`],
    [`apng`, `image/apng`],
    [`jpg`, `image/jpeg`],
    [`jpeg`, `image/jpeg`],
    [`gif`, `image/gif`],
    [`webp`, `image/webp`],
    [`avif`, `image/avif`],
    [`svg`, `image/svg+xml`],
    [`bmp`, `image/bmp`],
    [`ico`, `image/x-icon`],
]);
const DRAWN_TYPES = new Set(DRAWN.values());

/** The type a file of this name is drawn as, or undefined when it is not a picture this window draws. */
export const pictureType = (name: string): string | undefined => {
    const dot = name.lastIndexOf(`.`);
    return dot < 0 ? undefined : DRAWN.get(name.slice(dot + 1).toLowerCase());
};

/** A picked or pasted file is a picture to draw by its own type (a pasted screenshot's), or failing that by its name. */
export const isDrawnPicture = (file: Pick<File, `name` | `type`>): boolean => DRAWN_TYPES.has(file.type) || pictureType(file.name) !== undefined;
