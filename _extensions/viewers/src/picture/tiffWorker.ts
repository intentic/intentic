import { serveWorkerCall } from "@intentic/extension-ui/worker";
import { tiffToPicture, type TiffAnswer } from "./tiff";

// UTIF.js's CMYK conversion first asks `window.UDOC` (Photopea's optional colour management) and a worker has no
// `window`: pointed at the worker's own global, which has no UDOC either, it takes its plain CMYK-to-RGB path instead of
// throwing. Nothing else runs in this worker to be misled by it.
Object.assign(self, { window: self });

/* The TIFF decoder off the main thread: a scanned page can be tens of megapixels. The pixels it hands back (only where
   it could not encode a PNG) are transferred, not copied. */
serveWorkerCall(async (buffer: ArrayBuffer): Promise<TiffAnswer> => tiffToPicture(buffer), {
    transfer: (answer) => (answer.type === `pixels` && answer.rgba.buffer instanceof ArrayBuffer ? [answer.rgba.buffer] : []),
});
