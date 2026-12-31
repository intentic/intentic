/* A VISITOR'S PICTURE, before it leaves the page: how large it is, so its place can be held, and smaller where it is a
   photograph straight off a phone, whose twelve megapixels nobody reads an answer in. Drawn by the browser itself, off the
   page. What cannot be read as a picture goes as it is. */

// Left alone up to here; past it, drawn again no larger than this along its longer side.
const HEAVY = 1.5 * 1024 * 1024;
const SIDE_MAX = 2_560;
const QUALITY = 0.86;

const SHRINKS = new Set(["image/jpeg", "image/png", "image/webp"]);

export interface Prepared {
    readonly file: Blob;
    readonly type: string;
    readonly width?: number | undefined;
    readonly height?: number | undefined;
}

export const prepared = async (file: File): Promise<Prepared> => {
    const as = { file, type: file.type };
    if (!file.type.startsWith("image/") || typeof createImageBitmap !== "function") {
        return as;
    }
    // named as a picture and it is not one this browser reads: its bytes still go
    const bitmap = await createImageBitmap(file).catch(() => undefined);
    if (bitmap === undefined) {
        return as;
    }
    const { width, height } = bitmap;
    try {
        const scale = Math.min(1, SIDE_MAX / Math.max(width, height));
        if (file.size <= HEAVY || !SHRINKS.has(file.type)) {
            return { ...as, width, height };
        }
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        // A JPEG has no see-through parts, so what may have them goes as WebP, where the browser writes one.
        const drawn = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, file.type === "image/jpeg" ? "image/jpeg" : "image/webp", QUALITY));
        return drawn === null || drawn.size > file.size * 0.8 ? { ...as, width, height } : { file: drawn, type: drawn.type, width: canvas.width, height: canvas.height };
    } finally {
        bitmap.close();
    }
};

const ENDINGS: Readonly<Record<string, string>> = { "image/jpeg": "jpg", "image/webp": "webp" };
/** The name of a picture that was drawn again as another kind. */
export const renamed = (name: string, before: string, after: string): string =>
    before === after || ENDINGS[after] === undefined ? name : `${name.replace(/\.[^.]*$/, "")}.${ENDINGS[after]}`;
