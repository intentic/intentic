// Types of map.mjs, for the TypeScript that draws with it. Copied beside it wherever it is copied.

// How a group's parts work together, read left to right. An end is a part, a group, or plain words: "You", "a spare PC".
export interface MapPicture {
    readonly columns: readonly (readonly string[])[];
    readonly wires: readonly (readonly [string, string, string])[];
}
export interface MapGroup {
    readonly id: string;
    readonly name: string;
    readonly asks: string;
    readonly place: string;
    readonly accent?: string;
    // What its own page says first; `asks` where it has none.
    readonly oneLiner?: string;
    readonly picture?: MapPicture;
    readonly facts?: readonly string[];
}
export interface MapPart {
    readonly id: string;
    readonly name: string;
    readonly oneLiner: string;
    readonly group?: string;
    readonly accent?: string;
    readonly facts?: readonly string[];
    readonly tasks?: readonly string[];
    readonly links?: readonly { readonly label: string; readonly href: string }[];
    readonly packages: readonly string[];
    readonly areas?: readonly string[];
}
// A step of one task, or a word a newcomer meets. `to` is the part, group or guide that owns it.
export interface MapEntry {
    readonly name: string;
    readonly says: string;
    readonly to?: string;
}
// What the drawing reads of a repo.json. A wire is a sentence: from, verb, to; an end is a part, a group, or a word.
export interface MapDoc {
    readonly oneLiner?: string;
    // Guides for a first visit, before any part.
    readonly start?: readonly string[];
    readonly steps?: readonly MapEntry[];
    readonly words?: readonly MapEntry[];
    readonly groups?: readonly MapGroup[];
    readonly components: readonly MapPart[];
    readonly wires?: readonly (readonly [string, string, string])[];
}
export type MapTarget = "group" | "part" | "guide" | "code";
export interface MapAt {
    readonly href: (kind: MapTarget, id: string) => string;
}

export declare const LIMITS: Readonly<
    Record<"line" | "asks" | "verb" | "facts" | "fact" | "parts" | "groups" | "columns" | "near" | "steps" | "words", number>
>;
export declare const MAP_CSS: string;
export declare const groupsOf: (doc: MapDoc) => readonly MapGroup[];
export declare const partsOf: (doc: MapDoc) => readonly MapPart[];
export declare const partsIn: (doc: MapDoc, group: string) => readonly MapPart[];
export declare const partOf: (doc: MapDoc, id: string) => MapPart | undefined;
export declare const groupOf: (doc: MapDoc, id: string) => MapGroup | undefined;
export declare const guidesOf: (doc: MapDoc) => readonly string[];
export declare const mapProblems: (doc: unknown) => string[];
export declare const stepsHtml: (doc: MapDoc, at: MapAt) => string;
export declare const wordsHtml: (doc: MapDoc, at: MapAt) => string;
export declare const overviewHtml: (doc: MapDoc, at: MapAt) => string;
export declare const groupHtml: (doc: MapDoc, at: MapAt, id: string) => string;
export declare const partHtml: (doc: MapDoc, at: MapAt, id: string) => string;
