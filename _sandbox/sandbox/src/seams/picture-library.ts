import { createRequire } from "node:module";
import type libraryOf from "sharp";

type PictureLibrary = typeof libraryOf;

/**
 * `sharp`, loaded by the first picture it is asked for. Imported, it cost every start of the daemon 125 ms and its native
 * library's memory (2026-12-31), and most starts never see a picture. Node keeps what it loaded, so later calls cost nothing.
 */
export const sharp = (...given: Parameters<PictureLibrary>): ReturnType<PictureLibrary> =>
    // SAFETY: require returns sharp's module.exports, the function its typings describe.
    (createRequire(import.meta.url)("sharp") as PictureLibrary)(...given);
