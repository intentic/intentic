import { withinStill, type Rect } from "./pointGeometry";

// The image a pick hands the agent: the still the sandbox took of that part of the page, with the element outlined and
// the pick's number in its corner, so the image and the numbered lines of text say the same thing. An area is its own
// still, so it gets only the number. A pick whose still could not be taken has no image; its lines still go.

// The outline's colour: the editor's accent, fixed here since the image leaves the editor's theme.
const MARK = `#f2621f`;

const badge = (context: CanvasRenderingContext2D, n: number, x: number, y: number, unit: number): void => {
    const size = 20 * unit;
    context.fillStyle = MARK;
    context.beginPath();
    context.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = `#ffffff`;
    context.font = `600 ${12 * unit}px sans-serif`;
    context.textAlign = `center`;
    context.textBaseline = `middle`;
    context.fillText(String(n), x + size / 2, y + size / 2 + unit * 0.5);
};

/**
 * The pick's still as a PNG named `point-<n>.png`: `box` (picture px) outlined within `crop` (the picture px the still
 * covers), or no outline for an area. Undefined when the still cannot be drawn.
 */
export const markedStill = async (still: Blob, n: number, crop: Rect, box: Rect | undefined): Promise<File | undefined> => {
    // allow(silent-catch): bytes the browser cannot decode are a pick with no image, which its lines still describe.
    const image = await createImageBitmap(still).catch(() => undefined);
    const canvas = document.createElement(`canvas`);
    const context = canvas.getContext(`2d`);
    if (image === undefined || context === null || image.width === 0) {
        return undefined;
    }
    canvas.width = image.width;
    canvas.height = image.height;
    context.drawImage(image, 0, 0);
    image.close();
    // Sized to the still, so a 2× display's image carries a mark as legible as a 1× one's.
    const unit = Math.max(1, canvas.width / crop.width);
    if (box === undefined) {
        badge(context, n, 6 * unit, 6 * unit, unit);
    } else {
        const at = withinStill(box, crop, { width: canvas.width, height: canvas.height });
        context.strokeStyle = MARK;
        context.lineWidth = 2 * unit;
        context.strokeRect(at.x - unit, at.y - unit, at.width + 2 * unit, at.height + 2 * unit);
        badge(context, n, Math.max(0, at.x - 10 * unit), Math.max(0, at.y - 22 * unit), unit);
    }
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, `image/png`));
    return png === null ? undefined : new File([png], `point-${n}.png`, { type: `image/png` });
};
