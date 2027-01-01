import { reactive } from "vue";
import { osScannersPage } from "../../../osSettings";

// THE PAGES' PICTURES. A page comes as large as it was scanned, some tens of megabytes once it is drawn, so the list shows
// small copies, made one at a time, and only the page that is looked at is there in full.

/** As wide as a page is in the list, on a screen that draws everything twice as fine. */
const SMALL_PX = 280;

/** Each page's small picture, by its number, once it is made. */
export const smallPictures = reactive(new Map<number, string>());
const failed = new Set<number>();

/** The whole picture. Whoever asked lets it go (`URL.revokeObjectURL`). */
export const wholePicture = async (id: number): Promise<string> => URL.createObjectURL(new Blob([await osScannersPage(id)], { type: `image/jpeg` }));

const draw = async (id: number): Promise<string> => {
    const whole = await wholePicture(id);
    try {
        const image = new Image();
        image.src = whole;
        await image.decode();
        const canvas = document.createElement(`canvas`);
        canvas.width = Math.min(SMALL_PX, image.naturalWidth);
        canvas.height = Math.round((canvas.width * image.naturalHeight) / image.naturalWidth);
        const context = canvas.getContext(`2d`);
        if (context === null) {
            throw new Error(`this window cannot draw the page`);
        }
        context.imageSmoothingQuality = `high`;
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const small = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, `image/jpeg`, 0.85));
        if (small === null) {
            throw new Error(`this window cannot draw the page`);
        }
        return URL.createObjectURL(small);
    } finally {
        URL.revokeObjectURL(whole);
    }
};

let wanted: readonly number[] = [];
let drawing = false;

const drawNext = async (): Promise<void> => {
    if (drawing) {
        return;
    }
    drawing = true;
    for (let id = wanted.find((each) => !smallPictures.has(each) && !failed.has(each)); id !== undefined; id = wanted.find((each) => !smallPictures.has(each) && !failed.has(each))) {
        try {
            const small = await draw(id);
            // Thrown away meanwhile.
            if (wanted.includes(id)) {
                smallPictures.set(id, small);
            } else {
                URL.revokeObjectURL(small);
            }
        } catch (error) {
            failed.add(id);
            console.error(`[system settings] a scanned page could not be drawn:`, error);
        }
    }
    drawing = false;
};

/** The pages there are now: a picture of each, and none of any other. */
export const showPictures = (ids: readonly number[]): void => {
    wanted = ids;
    for (const [id, small] of smallPictures) {
        if (!ids.includes(id)) {
            URL.revokeObjectURL(small);
            smallPictures.delete(id);
        }
    }
    void drawNext();
};
