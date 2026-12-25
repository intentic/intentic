import { formatCount, formatFixed } from "../../lib/format.js";

/**
 * A figure's number as a reader takes it in: thousands separated the way the app's language does it, since a bare 18400
 * is read slower than 18,400, and a fraction with the decimals it was written with, up to three.
 */
export const figureNumber = (value: number): string => {
    const decimals = Math.min(3, (String(value).split(`.`)[1] ?? ``).length);
    return decimals === 0 ? formatCount(value) : formatFixed(value, decimals);
};
