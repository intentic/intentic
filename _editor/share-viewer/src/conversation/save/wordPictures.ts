import type { WordPicture } from "./word";

// The conversation's pictures as a Word document takes them: their size in pixels, and a PNG of any that Word may not open
// (WebP, AVIF, SVG).

const KEPT: Readonly<Record<string, WordPicture["type"]>> = { "image/png": `png`, "image/jpeg": `jpeg`, "image/gif": `gif` };

const loaded = async (address: string): Promise<HTMLImageElement> => {
    const image = new Image();
    image.src = address;
    await image.decode();
    return image;
};

// An SVG that names no size of its own is drawn at the width a page gives it.
const UNSIZED = 800;

export const wordPicture = async (address: string, type: string, bytes: Uint8Array): Promise<WordPicture | undefined> => {
    try {
        const image = await loaded(address);
        const width = image.naturalWidth || UNSIZED;
        const height = image.naturalHeight || Math.round(UNSIZED * 0.6);
        const kept = KEPT[type];
        if (kept !== undefined) {
            return { type: kept, bytes, width, height };
        }
        const canvas = document.createElement(`canvas`);
        // Twice its size, so a drawing stays sharp on paper.
        const scale = type === `image/svg+xml` ? 2 : 1;
        canvas.width = width * scale;
        canvas.height = height * scale;
        canvas.getContext(`2d`)?.drawImage(image, 0, 0, canvas.width, canvas.height);
        const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, `image/png`));
        return png === null ? undefined : { type: `png`, bytes: new Uint8Array(await png.arrayBuffer()), width, height };
    } catch {
        // a picture this browser cannot draw is named in the document instead.
        return undefined;
    }
};
