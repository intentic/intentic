import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inlineAppearance } from "../vite.appearance";

/** The appearance script as Vite writes it into `page`. */
export const bootScript = async (page: string): Promise<string> => {
    const html = await inlineAppearance(readFileSync(resolve(import.meta.dirname, page), `utf8`));
    const body = /<script data-appearance>([\s\S]*?)<\/script>/u.exec(html)?.[1];
    if (!body) {
        throw new Error(`Missing appearance script in ${page}`);
    }
    return body;
};
