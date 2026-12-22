import { isJsonObject, type JsonObject } from "./conversions.js";

// A document of choices (settings.json) holds only what differs from the defaults its schema states: a key left out
// reads as today's default, so a changed default reaches everyone who never chose, and what the file names is a choice.

/** One JSON value against another, whatever order their keys stand in; a key holding undefined is one that is not there. */
export const sameJson = (a: unknown, b: unknown): boolean => {
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((value, index) => sameJson(value, b[index]));
    }
    if (isJsonObject(a) && isJsonObject(b)) {
        return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => sameJson(a[key], b[key]));
    }
    return a === b;
};

/**
 * `value` less every key that says what leaving it out says, `defaults` being what an absent key reads as. An object
 * beside an object default is taken key by key, so one changed field of a group does not carry the rest of it; one that
 * lacks a key its default holds is kept whole, since leaving that key out would bring the default back.
 */
export const withoutDefaults = (value: JsonObject, defaults: JsonObject): JsonObject => {
    const chosen: JsonObject = {};
    for (const [key, held] of Object.entries(value)) {
        const usual = defaults[key];
        if (isJsonObject(held) && isJsonObject(usual) && Object.keys(usual).every((name) => Object.hasOwn(held, name))) {
            const rest = withoutDefaults(held, usual);
            if (Object.keys(rest).length > 0) {
                chosen[key] = rest;
            }
        } else if (!sameJson(held, usual)) {
            chosen[key] = held;
        }
    }
    return chosen;
};
