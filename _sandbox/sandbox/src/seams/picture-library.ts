import { createRequire } from "node:module";
import type libraryOf from "sharp";

type PictureLibrary = typeof libraryOf;

let loaded: PictureLibrary | undefined;

/**
 * `sharp`, loaded by the first picture it is asked for. Imported, it cost every start of the daemon 125 ms and its native
 * library's memory (2026-12-31), and most starts never see a picture. Cached here after first load so per-frame callers
 * never re-create a require handle or re-resolve the module.
 */
export const sharp = (...given: Parameters<PictureLibrary>): ReturnType<PictureLibrary> => {
    // SAFETY: require returns sharp's module.exports, the function its typings describe.
    loaded ??= createRequire(import.meta.url)("sharp") as PictureLibrary;
    return loaded(...given);
};
