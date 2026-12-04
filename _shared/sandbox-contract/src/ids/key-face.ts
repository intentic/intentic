import * as adventurer from "@dicebear/adventurer";
import { createAvatar } from "@dicebear/core";
import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { z } from "zod";
import { ANIMALS, DESCRIPTORS, QUALIFIERS } from "./key-face-words.js";

/* WHO A KEY IS, AT A GLANCE: a face and a three-word name drawn from the key's hash, the way Atlas draws its identities
   (@app_/avatars, @app_/names), so the same key wears the same face and name in both, and two names claimed by one key
   wear one face. Pure and deterministic: nothing is fetched, no picture comes from the network. Shared here so the
   Network feed (a signer's key) and the editor's Messages (a sandbox's fingerprint) draw one sandbox with one face. */

// An Atlas key is hashed as Atlas hashes it (BLAKE3 of the base64-decoded key), a Nostr key as its 32 bytes, anything
// else (a DID, a fingerprint, a byline) as its UTF-8 text.
const HEX_KEY = /^[0-9a-f]{64}$/u;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;
const bytesOf = (value: string): Uint8Array => {
    if (HEX_KEY.test(value)) {
        return Uint8Array.from(value.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
    }
    // A Falcon-1024 key is about 2400 characters of base64; a short base64-looking word ("Lobsters") is a word.
    if (value.length >= 44 && value.length % 4 === 0 && BASE64.test(value)) {
        return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
    }
    return utf8ToBytes(value);
};

/** The hex hash a face and a name are drawn from. */
export const identityHash = (value: string): string => bytesToHex(blake3(bytesOf(value)));

// The hash's bytes read from its end, as Atlas reads them: the last byte first.
const tailBytes = (hex: string, count: number, offset = 0): number[] =>
    Array.from({ length: count }, (_, index) => {
        const from = hex.length - (offset + index + 1) * 2;
        return Number.parseInt(hex.slice(from, from + 2), 16) || 0;
    });

const pick = <T>(from: readonly T[], at: number, otherwise: T): T => from[at % from.length] ?? otherwise;

/** "Utterly brave otter": three words from the hash's last six bytes, two bytes each. */
export const nameOfHash = (hex: string): string => {
    const bytes = tailBytes(hex, 6);
    const word = (from: readonly string[], at: number): string => pick(from, ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0), ``);
    const name = `${word(QUALIFIERS, 0)} ${word(DESCRIPTORS, 2)} ${word(ANIMALS, 4)}`;
    return `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
};

// Atlas's palette: the style's four skin tones and four it added.
const SKIN = [`f2d3b1`, `ecad80`, `9e5622`, `763900`, `c3cde0`, `b9b4b8`, `b7c7a5`, `e3b3c1`] as const;
type Part = `features` | `eyes` | `eyebrows` | `mouth` | `hair` | `glasses` | `earrings`;
type Variant<K extends Part> = NonNullable<adventurer.Options[K]>[number];
// Each group's variants in the order the style's schema lists them as its default, which is the order Atlas picks from.
const ListedSchema = z.object({ default: z.array(z.string()) });
const listed = (group: Part): readonly string[] => ListedSchema.safeParse(adventurer.schema.properties?.[group]).data?.default ?? [];
const VARIANTS = {
    features: listed(`features`),
    eyes: listed(`eyes`),
    eyebrows: listed(`eyebrows`),
    mouth: listed(`mouth`),
    hair: listed(`hair`),
    glasses: listed(`glasses`),
    earrings: listed(`earrings`),
} satisfies Record<Part, readonly string[]>;
// The schema is generated with the Options type, so what it lists is what the type names.
const isVariant = <K extends Part>(group: K, value: string | undefined): value is Variant<K> => value !== undefined && VARIANTS[group].includes(value);
const variant = <K extends Part>(group: K, at: number): Variant<K>[] => {
    const all = VARIANTS[group];
    const one = all[at % Math.max(1, all.length)];
    return isVariant(group, one) ? [one] : [];
};
const hex2 = (value: number): string => value.toString(16).padStart(2, `0`);

// The face's bytes sit past the name's six and one spare, so the face and the name vary apart.
const FACE_OFFSET = 7;
const drawn = new Map<string, string>();

/** The face for a hash, as an inline SVG picture (nothing is fetched), drawn once per hash. */
export const faceOfHash = (hex: string): string => {
    const kept = drawn.get(hex);
    if (kept !== undefined) {
        return kept;
    }
    const b = tailBytes(hex, 12, FACE_OFFSET);
    const at = (index: number): number => b[index] ?? 0;
    const picture = createAvatar(adventurer, {
        seed: ``,
        base: [`default`],
        skinColor: [pick(SKIN, at(0), SKIN[0])],
        features: variant(`features`, at(1)),
        featuresProbability: 100,
        eyes: variant(`eyes`, at(2)),
        eyebrows: variant(`eyebrows`, at(3)),
        mouth: variant(`mouth`, at(4)),
        hair: variant(`hair`, at(5)),
        hairProbability: 100,
        glasses: variant(`glasses`, at(6)),
        glassesProbability: 100,
        earrings: variant(`earrings`, at(7)),
        earringsProbability: 100,
        hairColor: [`${hex2(at(9))}${hex2(at(10))}${hex2(at(11))}`],
    }).toDataUri();
    drawn.set(hex, picture);
    return picture;
};
