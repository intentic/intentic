// Types of map.mjs, for the TypeScript that draws with it. Copied beside it wherever it is copied.

// How a group's parts work together, read left to right. An end is a part, a group, or a word such as "You".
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
// What the drawing reads of a repo.json: from, what it says, to.
export interface MapDoc {
    readonly groups?: readonly MapGroup[];
    readonly components: readonly MapPart[];
    readonly wires?: readonly (readonly [string, string, string])[];
}
export type MapTarget = "group" | "part" | "task" | "code";
export interface MapAt {
    readonly href: (kind: MapTarget, id: string) => string;
}

export declare const LIMITS: Readonly<Record<"line" | "asks" | "verb" | "facts" | "fact" | "parts" | "groups" | "columns", number>>;
export declare const MAP_CSS: string;
export declare const groupsOf: (doc: MapDoc) => readonly MapGroup[];
export declare const partsOf: (doc: MapDoc) => readonly MapPart[];
export declare const partsIn: (doc: MapDoc, group: string) => readonly MapPart[];
export declare const partOf: (doc: MapDoc, id: string) => MapPart | undefined;
export declare const groupOf: (doc: MapDoc, id: string) => MapGroup | undefined;
export declare const mapProblems: (doc: unknown) => string[];
export declare const overviewHtml: (doc: MapDoc, at: MapAt) => string;
export declare const groupHtml: (doc: MapDoc, at: MapAt, id: string) => string;
export declare const partHtml: (doc: MapDoc, at: MapAt, id: string) => string;
