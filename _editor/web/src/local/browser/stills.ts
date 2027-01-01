import { afterPaint } from "../../lib/afterPaint";

// PICTURES OF WHAT IS NOT SEEN for as long as something hangs there: a page, a program's window in its hole, the dialogs over that.

/** `picture`, ready to be drawn; none where it will not be read, and what hangs there is shown without. */
export const imageOf = async (picture: Promise<Blob | undefined>): Promise<ImageBitmap | undefined> => {
    try {
        const taken = await picture;
        return taken === undefined ? undefined : await createImageBitmap(taken);
    } catch (error) {
        console.warn(`browser: a picture could not be drawn`, error);
        return undefined;
    }
};

/** Resolves once `image` is on screen. */
export const draw = async (canvas: HTMLCanvasElement, image: ImageBitmap): Promise<void> => {
    [canvas.width, canvas.height] = [image.width, image.height];
    canvas.getContext(`2d`)?.drawImage(image, 0, 0);
    canvas.hidden = false;
    await afterPaint();
};
