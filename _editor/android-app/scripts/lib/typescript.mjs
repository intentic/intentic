// Reads a value out of the web's TypeScript source, which imports its siblings by their built names (`./statusGlyphs.js`).
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

registerHooks({
    resolve(specifier, context, next) {
        if (specifier.startsWith(`.`) && specifier.endsWith(`.js`) && context.parentURL?.endsWith(`.ts`)) {
            const source = new URL(specifier.replace(/\.js$/u, `.ts`), context.parentURL);
            if (existsSync(fileURLToPath(source))) {
                return next(source.href, context);
            }
        }
        return next(specifier, context);
    },
});

/** What the TypeScript module at `path` exports. */
export const source = (path) => import(pathToFileURL(path).href);
