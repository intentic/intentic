import { escapeRegExp } from "@intentic/base/escape";

/* The two things every zip-of-XML deriver needs and no library is worth pulling in for: entity decoding for text pulled out of XML by regex. */

const NAMED: Readonly<Record<string, string>> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

// One pass, so an escaped escape is decoded once; a reference to no character (past U+10FFFF) stays as it was written.
export const decodeEntities = (text: string): string =>
    text.replaceAll(/&(?:#[xX]([0-9a-fA-F]+)|#(\d+)|(lt|gt|quot|apos|amp));/g, (written, hex?: string, decimal?: string, name?: string) => {
        if (name !== undefined) {
            return NAMED[name] ?? written;
        }
        const code = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
        return code <= 0x10_ff_ff ? String.fromCodePoint(code) : written;
    });

/** The value of `name="…"` (or `name='…'`) inside a tag's attribute text, decoded; undefined when absent. */
export const attributeOf = (attributes: string, name: string): string | undefined => {
    const match = new RegExp(`(?:^|\\s)${escapeRegExp(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes);
    if (match === null) {
        return undefined;
    }
    return decodeEntities(match[1] ?? match[2] ?? "");
};
