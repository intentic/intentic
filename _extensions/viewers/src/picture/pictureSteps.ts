/* The ways to draw a picture only Safari decodes (TIFF, HEIC), in the order they are tried; the first that draws wins. */

// `decode`: the viewer's own JavaScript decoder (TIFF only). `original`: the file as it is, in an <img>, which Safari and
// WebKit on Apple systems draw. `rendition`: a WebP the daemon makes of it (GET /workspace/media?playable), where the
// sandbox has the tools.
export type PictureStep = `decode` | `original` | `rendition`;

// A TIFF is decoded here first: it works in every webview, offline and in a folder on this computer too, and its bytes
// are then at hand for the other two. A HEIC has no decoder here (HEVC is patent-encumbered and its decoders LGPL), so
// it goes to Safari's own, then to the daemon.
export const pictureSteps = (path: string): readonly PictureStep[] => (/\.tiff?$/i.test(path) ? [`decode`, `original`, `rendition`] : [`original`, `rendition`]);
