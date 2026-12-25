/* A DOCUMENT, AS THE BROWSER DRAWS ONE: what a page has to say, with nothing of how its site would have shown it. Every kind
   of part there is is one of these, so whatever a site sends, no markup, style or script of its own reaches this window. */

/** A run of words. */
export type Inline =
    | string
    | { readonly kind: `strong` | `em` | `code` | `mark` | `sub` | `sup` | `strike`; readonly of: readonly Inline[] }
    | { readonly kind: `link`; readonly url: string; readonly of: readonly Inline[] }
    /** A picture as large as a word: a formula, a flag. */
    | { readonly kind: `glyph`; readonly url: string; readonly alt: string; readonly height?: number }
    | { readonly kind: `break` };

export interface Picture {
    readonly url: string;
    readonly alt: string;
    /** As its page says, which leaves its room before it comes. */
    readonly width?: number;
    readonly height?: number;
}

type Part =
    | { readonly kind: `heading`; readonly level: 2 | 3 | 4; readonly of: readonly Inline[] }
    | { readonly kind: `paragraph`; readonly of: readonly Inline[] }
    | { readonly kind: `list`; readonly ordered: boolean; readonly start: number; readonly items: readonly (readonly Block[])[] }
    | { readonly kind: `quote`; readonly of: readonly Block[] }
    | { readonly kind: `code`; readonly text: string; readonly lang?: string }
    | { readonly kind: `picture`; readonly picture: Picture; readonly caption: readonly Inline[] }
    /** A film, a recording or a frame of another site's, which is watched there. */
    | { readonly kind: `media`; readonly url: string; readonly title: string }
    | { readonly kind: `table`; readonly head: readonly (readonly Inline[])[]; readonly rows: readonly (readonly (readonly Inline[])[])[] }
    | { readonly kind: `rule` };

/** `ids`: what links to this place in the document name it by. */
export type Block = Part & { readonly ids?: readonly string[] };

export interface ReadingDoc {
    readonly title: string;
    readonly byline?: string;
    readonly site?: string;
    /** When it was published, in milliseconds. */
    readonly published?: number;
    readonly lang?: string;
    readonly dir?: `ltr` | `rtl`;
    readonly blocks: readonly Block[];
}

/** The words of a run, as they are read aloud. */
export const wordsOf = (line: readonly Inline[]): string =>
    line.map((part) => (typeof part === `string` ? part : part.kind === `glyph` ? part.alt : part.kind === `break` ? ` ` : wordsOf(part.of))).join(``);
