import type { CaptureResult } from "posthog-js";
import { areaWord, EXTENSION } from "./productWords";

// WHERE A CLICK WAS, as two properties a dashboard can break a click down by (productWords.ts says why): `area`, the
// innermost region around the clicked element (`data-area`), and `tile`, the rail tile it was (`data-tile`). Both are
// read off the element chain the SDK sends with a click, a rage click and a dead click, after eventPrivacy.ts has masked
// it, and taken only where the masked value is still one of the product's words; an event with neither carries neither.

// The chain lists the clicked element first and its ancestors after it, each attribute as `attr__name="value"` with a
// quote inside the value escaped, so the first match is the innermost element that carries the attribute.
const fieldOf = (name: string): RegExp => new RegExp(`(?:^|[";:])attr__${name}="((?:[^"\\\\]|\\\\.)*)"`);
const AREA_FIELD = fieldOf(`data-area`);
const TILE_FIELD = fieldOf(`data-tile`);

// A tile word: the masked value, which is a place the product names or `extension`, never stars.
const TILE_WORD = /^[a-z][\w-]{0,63}$/i;

/** Where a click was, in the product's words: each part only where the chain names one. */
export interface ClickPlace {
    area?: string;
    tile?: string;
}

/** The region and the rail tile a chain names, each only where it is one of the product's words. */
export const placeOf = (chain: string): ClickPlace => {
    const place: ClickPlace = {};
    const area = areaWord(AREA_FIELD.exec(chain)?.[1] ?? ``);
    if (area !== undefined) {
        place.area = area;
    }
    const tile = TILE_FIELD.exec(chain)?.[1];
    if (tile !== undefined && (tile === EXTENSION || TILE_WORD.test(tile))) {
        place.tile = tile;
    }
    return place;
};

/** Stamps `area` and `tile` on an event that carries a clicked element, after eventPrivacy has masked it. */
export const stampPlace = (event: CaptureResult | null): CaptureResult | null => {
    const chain: unknown = event?.properties[`$elements_chain`];
    if (event === null || chain === undefined) {
        return event;
    }
    // The SDK's chain is a string; anything else names no place.
    const place = placeOf(String(chain));
    return Object.keys(place).length === 0 ? event : { ...event, properties: { ...event.properties, ...place } };
};
