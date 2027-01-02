import { fitSize } from "@intentic/base/image-fit";

// A captured tab shrunk to what a model reads whole (@intentic/base/image-fit), the size the desktop agent sends its
// screens at. captureVisibleTab captures device pixels, so a retina or 4K tab is three to seven times that many pixels,
// as many more bytes over the socket as base64, and the model API shrinks it back anyway. Still PNG: page text stays
// crisp, as the desktop agent's do.

const PNG_DATA_URL = /^data:image\/png;base64,/u;

const base64Of = (bytes: Uint8Array): string => {
    const native = bytes.toBase64?.();
    if (native !== undefined) {
        return native;
    }
    let binary = "";
    // In slices: String.fromCharCode takes its bytes as arguments, and a whole screenshot overflows the call stack.
    for (let at = 0; at < bytes.length; at += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
    }
    return btoa(binary);
};

// Reads PNG width/height directly from the 24-byte IHDR header so captures that already fit skip fetch/Blob/ImageBitmap decoding.
const pngDimensions = (base64: string): { readonly width: number; readonly height: number } | undefined => {
    if (base64.length < 32) {
        return undefined;
    }
    try {
        const head = atob(base64.slice(0, 32));
        if (
            head.length < 24 ||
            head.charCodeAt(0) !== 0x89 ||
            head.charCodeAt(1) !== 0x50 ||
            head.charCodeAt(2) !== 0x4e ||
            head.charCodeAt(3) !== 0x47 ||
            head.charCodeAt(12) !== 0x49 ||
            head.charCodeAt(13) !== 0x48 ||
            head.charCodeAt(14) !== 0x44 ||
            head.charCodeAt(15) !== 0x52
        ) {
            return undefined;
        }
        const u32 = (at: number): number =>
            ((head.charCodeAt(at) << 24) | (head.charCodeAt(at + 1) << 16) | (head.charCodeAt(at + 2) << 8) | head.charCodeAt(at + 3)) >>> 0;
        const width = u32(16);
        const height = u32(20);
        return width > 0 && height > 0 ? { width, height } : undefined;
    } catch {
        return undefined;
    }
};

/** The capture's PNG as base64, shrunk to fit; as captured when it already fits or the browser cannot draw it. */
export const fitCapture = async (dataUrl: string): Promise<string> => {
    const captured = dataUrl.replace(PNG_DATA_URL, "");
    const dims = pngDimensions(captured);
    if (dims !== undefined) {
        const fitted = fitSize(dims.width, dims.height);
        if (fitted.width === dims.width && fitted.height === dims.height) {
            return captured;
        }
    }
    const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
    const size = fitSize(bitmap.width, bitmap.height);
    const canvas = size.width === bitmap.width && size.height === bitmap.height ? undefined : new OffscreenCanvas(size.width, size.height);
    const context = canvas?.getContext("2d") ?? null;
    if (canvas === undefined || context === null) {
        bitmap.close();
        return captured;
    }
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    bitmap.close();
    return base64Of(new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer()));
};
